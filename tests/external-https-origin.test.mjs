import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url)).replaceAll("\\", "/");
const publicOrigin = "https://duizhang.doer-soft.cn:5253";
const internalUrl = "http://duizhang.doer-soft.cn:5253/api/auth/login";
process.env.V3_PUBLIC_APP_ORIGIN = publicOrigin;
globalThis.__httpsOriginFixture = { loginCalls: 0, revoked: false };

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const path = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const suffix of ["", ".ts", ".mjs"]) if (existsSync(path + suffix)) return { url: pathToFileURL(path + suffix).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const path = url.startsWith("file:") ? fileURLToPath(url).replaceAll("\\", "/") : "";
    if (path.endsWith("/lib/server/auth/accounts.ts")) return {
      format: "module", shortCircuit: true,
      source: `export async function loginAccount(id,password,ip,agent,rememberMe){globalThis.__httpsOriginFixture.loginCalls++;globalThis.__httpsOriginFixture.rememberMe=rememberMe;return password === "correct" ? {ok:true,token:"fixture-token",user:{accountId:id,accountName:id,accountType:id === "ADMIN" ? "ADMIN_ACCOUNT" : "REGION_ACCOUNT",regionScope:id === "ADMIN" ? {kind:"ALL"} : {kind:"SELECTED",regions:["南京"]}}} : {ok:false,reason:"INVALID"}};
      export async function readAuthContext(cookie){return cookie ? {accountId:"REGION_NANJING",accountName:"南京",accountType:"REGION_ACCOUNT",regionScope:{kind:"SELECTED",regions:["南京"]},sessionId:"fixture",authenticated:true} : null}
      export async function revokeSession(){globalThis.__httpsOriginFixture.revoked=true}`,
    };
    if (path.endsWith(".ts") && path.startsWith(root)) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return next(url, context);
  },
});

const { requireSameOrigin } = await import("../lib/server/auth/guard.ts");
const { requestIsSecure } = await import("../lib/server/auth/public-origin.ts");
const login = await import("../app/api/auth/login/route.ts");
const session = await import("../app/api/auth/me/route.ts");
const headers = { host: "duizhang.doer-soft.cn:5253", origin: publicOrigin, "sec-fetch-site": "same-origin" };
const request = (changes = {}, url = internalUrl) => new Request(url, { headers: { ...headers, ...changes } });
const rejected = (r) => assert.throws(() => requireSameOrigin(r), (error) => error.status === 403 && error.code === "CSRF_REJECTED");

test("configured HTTPS origin survives TLS termination and ignores forwarded headers", () => {
  requireSameOrigin(request());
  assert.equal(requestIsSecure(request()), true);
  requireSameOrigin(request({ "x-forwarded-proto": "http", "x-forwarded-host": "evil.example" }));
  for (const changes of [
    { origin: "https://evil.example" },
    { origin: "http://duizhang.doer-soft.cn:5253" },
    { origin: "https://duizhang.doer-soft.cn:443" },
    { origin: "https://duizhang.doer-soft.cn" },
    { host: "evil.example" },
    { "sec-fetch-site": "cross-site" },
  ]) rejected(request(changes));
  rejected(request({}, "http://evil.example/api/auth/login"));
  rejected(request({ origin: "https://evil.example", "x-forwarded-proto": "https", "x-forwarded-host": "duizhang.doer-soft.cn:5253" }));
});

test("unconfigured local development retains request URL origin policy", () => {
  delete process.env.V3_PUBLIC_APP_ORIGIN;
  const local = new Request("http://127.0.0.1:39000/api/auth/login", { headers: { origin: "http://127.0.0.1:39000" } });
  requireSameOrigin(local);
  rejected(new Request(local.url, { headers: { origin: publicOrigin, "x-forwarded-proto": "https" } }));
  assert.equal(requestIsSecure(local), false);
  process.env.V3_PUBLIC_APP_ORIGIN = publicOrigin;
});

test("HTTPS login and logout keep Secure, HttpOnly and SameSite Strict", async () => {
  const loginRequest = (password, changes = {}) => new Request(internalUrl, { method: "POST", headers: { ...headers, "content-type": "application/json", ...changes }, body: JSON.stringify({ accountId: "REGION_NANJING", password }) });
  const before = globalThis.__httpsOriginFixture.loginCalls;
  const denied = await login.POST(loginRequest("correct", { origin: "https://evil.example", "x-forwarded-proto": "https" }));
  assert.equal(denied.status, 403);
  assert.equal(globalThis.__httpsOriginFixture.loginCalls, before);
  assert.equal((await login.POST(loginRequest("wrong"))).status, 401);
  const ok = await login.POST(loginRequest("correct"));
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("set-cookie"), /; HttpOnly; SameSite=Strict; Max-Age=43200; Secure/);
  const admin = await login.POST(new Request(internalUrl, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ accountId: "ADMIN", password: "correct" }) }));
  assert.equal((await admin.json()).user.accountType, "ADMIN_ACCOUNT");
  const me = await session.GET(new Request("http://duizhang.doer-soft.cn:5253/api/auth/me", { headers: { cookie: "recon_session=fixture" } }));
  assert.equal((await me.json()).user.regionScope.regions[0], "南京");
  const logout = await session.DELETE(new Request("http://duizhang.doer-soft.cn:5253/api/auth/me", { method: "DELETE", headers }));
  assert.equal(logout.status, 200);
  assert.equal(globalThis.__httpsOriginFixture.revoked, true);
  assert.match(logout.headers.get("set-cookie"), /; HttpOnly; SameSite=Strict; Max-Age=0; Secure/);
});

test("remember me requires HTTPS and a boolean opt-in and sets only an opaque Secure cookie", async () => {
  const send = (url, requestHeaders, extra) => login.POST(new Request(url, {
    method: "POST", headers: requestHeaders,
    body: JSON.stringify({ accountId: "REGION_NANJING", password: "correct", ...extra }),
  }));
  const optedIn = await send(internalUrl, headers, { rememberMe: true });
  assert.equal(optedIn.status, 200);
  assert.equal(globalThis.__httpsOriginFixture.rememberMe, true);
  assert.equal(optedIn.headers.get("set-cookie"), "recon_session=fixture-token; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000; Secure");
  assert.deepEqual(Object.keys(await optedIn.json()), ["user"]);
  const optedOut = await send(internalUrl, headers, { rememberMe: false });
  assert.match(optedOut.headers.get("set-cookie"), /Max-Age=43200; Secure$/);
  for (const rememberMe of ["true", 1, null]) {
    const response = await send(internalUrl, headers, { rememberMe });
    assert.equal(response.status, 400);
    assert.equal(response.headers.has("set-cookie"), false);
  }
  const wrong = await send(internalUrl, headers, { rememberMe: true, password: "wrong" });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.has("set-cookie"), false);
  delete process.env.V3_PUBLIC_APP_ORIGIN;
  try {
    const local = "http://127.0.0.1:39000";
    const before = globalThis.__httpsOriginFixture.loginCalls;
    const insecure = await send(local + "/api/auth/login", { origin: local, "x-forwarded-proto": "https" }, { rememberMe: true });
    assert.equal(insecure.status, 400);
    assert.equal(insecure.headers.has("set-cookie"), false);
    assert.equal(globalThis.__httpsOriginFixture.loginCalls, before);
    const ordinary = await send(local + "/api/auth/login", { origin: local }, {});
    assert.equal(ordinary.status, 200);
    assert.match(ordinary.headers.get("set-cookie"), /Max-Age=43200$/);
  } finally {
    process.env.V3_PUBLIC_APP_ORIGIN = publicOrigin;
  }
});
