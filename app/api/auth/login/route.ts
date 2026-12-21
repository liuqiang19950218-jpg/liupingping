import { requireSameOrigin } from "../../../../lib/server/auth/guard";
import { handleRouteError } from "../../../../lib/server/recon/errors";
import { loginAccount } from "../../../../lib/server/auth/accounts";
import { requestIsSecure } from "../../../../lib/server/auth/public-origin";
import { sessionLifetimeSeconds } from "../../../../lib/server/auth/session-lifetime";
export const runtime = "nodejs";

export async function POST(request: Request) {
  try { requireSameOrigin(request); } catch (error) { return handleRouteError(error, {}); }
  let body: { accountId?: unknown; password?: unknown; rememberMe?: unknown } | null;
  try { body = await request.json(); } catch { return Response.json({ error: "请求格式无效" }, { status: 400 }); }
  if (!body || typeof body.accountId !== "string" || typeof body.password !== "string" || body.password.length > 1024 || (body.rememberMe !== undefined && typeof body.rememberMe !== "boolean")) return Response.json({ error: "登录参数格式无效" }, { status: 400 });
  const rememberMe = body.rememberMe === true;
  try {
    const secure = requestIsSecure(request);
    if (rememberMe && !secure) return Response.json({ error: "请使用 HTTPS 地址登录，或取消勾选「30天内记住我」" }, { status: 400 });
    const result = await loginAccount(body.accountId, body.password, request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null, request.headers.get("user-agent"), rememberMe);
    if (!result.ok) return Response.json({ error: result.reason === "LOCKED" ? "登录尝试过多，请稍后再试" : result.reason === "SESSION_LIMIT" ? "该账号在线会话已达到上限" : "账号或密码不正确，或账号尚未完成安全初始化" }, { status: 401 });
    const response = Response.json({ user: { accountId: result.user.accountId, name: result.user.accountName, accountType: result.user.accountType, regionScope: result.user.regionScope } });
    response.headers.append("Set-Cookie", `recon_session=${result.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionLifetimeSeconds(rememberMe)}${secure ? "; Secure" : ""}`);
    return response;
  } catch { return Response.json({ error: "暂时无法处理登录，请稍后再试" }, { status: 503 }); }
}
