import { requireAuth, requireWriteAccess } from "../../../../lib/server/auth/guard";
import { withPostgresTransaction } from "../../../../db/postgres";
import { authorizeReconciliation, lockWriteSession, creationSource } from "../../../../lib/server/auth/write-policy";
import { authorizeAttachmentRead, deleteAttachment } from "../../../../lib/server/auth/attachments";
import { handleRouteError } from "../../../../lib/server/recon/errors";
import { handleRouteError as authRouteError } from "../../../../lib/server/recon/errors";
import { env } from "cloudflare:workers";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const KEY_PATTERN = /^\d{4}\/\d{2}\/[0-9a-f-]{36}\.(?:jpg|png|webp)$/;
const signatures = [
  { contentType: "image/jpeg", extension: "jpg", valid: (b: Uint8Array) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { contentType: "image/png", extension: "png", valid: (b: Uint8Array) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a },
  { contentType: "image/webp", extension: "webp", valid: (b: Uint8Array) => b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP" },
] as const;

const keyFrom = (request: Request) => new URL(request.url).searchParams.get("key") ?? "";
const safeKey = (key: string) => KEY_PATTERN.test(key);

function attachmentService() {
  const url = env.ATTACHMENT_SERVICE_URL;
  const token = env.ATTACHMENT_SERVICE_TOKEN;
  if (typeof url !== "string" || !url || typeof token !== "string" || !token) {
    throw new Error("附件存储服务暂不可用，请联系管理员配置。");
  }
  const target = new URL(url);
  if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error("附件存储服务地址无效。");
  return { url: target, token };
}

async function proxy(path: string, init: RequestInit = {}) {
  const service = attachmentService();
  const target = new URL(path, service.url);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    return await fetch(target, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${service.token}` },
      signal: controller.signal,
    });
  } catch {
    throw new Error("附件存储服务连接失败，请稍后重试。");
  } finally {
    clearTimeout(timeout);
  }
}

async function errorFrom(response: Response, fallback: string) {
  const payload = await response.json().catch(() => ({})) as { error?: unknown };
  return typeof payload.error === "string" ? payload.error : fallback;
}

export async function POST(request: Request) {
  try { await requireAuth(request); } catch (error) { return authRouteError(error, {}); }
  try {
    const auth = await requireWriteAccess(request);
    const form = await request.formData();
    const reconciliationId = String(form.get("reconciliationId") ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(reconciliationId)) return Response.json({error:"缺少对账记录标识"}, {status:400});
    return await withPostgresTransaction(async client => {
    await lockWriteSession(client, auth);
    await authorizeReconciliation(client, auth, reconciliationId);
    const file = form.get("file");
    if (!(file instanceof File)) return Response.json({ error: "请选择图片文件。" }, { status: 400 });
    if (!signatures.some((item) => item.contentType === file.type)) return Response.json({ error: "仅支持 JPG、PNG、WEBP 图片。" }, { status: 415 });
    if (!file.size) return Response.json({ error: "图片文件不能为空。" }, { status: 400 });
    if (file.size > MAX_IMAGE_BYTES) return Response.json({ error: "图片文件过大，请选择20MB以内的图片。" }, { status: 413 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const detected = signatures.find((item) => item.valid(bytes));
    if (!detected || detected.contentType !== file.type) return Response.json({ error: "图片内容校验失败，请选择真实 JPG、PNG 或 WEBP 图片。" }, { status: 415 });
    const body = new FormData();
    body.append("file", new File([bytes], "image", { type: detected.contentType }));
    const response = await proxy("/internal/attachments", { method: "POST", body });
    if (!response.ok) return Response.json({ error: await errorFrom(response, "图片上传失败，请重试。") }, { status: response.status === 401 ? 503 : response.status });
    const payload = await response.json() as { key: string; contentType: string; size: number };
    if (!safeKey(payload.key) || payload.contentType !== detected.contentType || payload.size !== bytes.byteLength) throw new Error("附件存储服务返回无效结果。");
    await client.query("INSERT INTO recon.account_attachments(object_key,reconciliation_id,created_by_account_id,data_source) VALUES($1,$2,$3,$4)", [payload.key,reconciliationId,auth.accountId,creationSource(auth)]);
    return Response.json(payload, { status: 201 });
    });
  } catch (error) {
    return handleRouteError(error, {});
  }
}

export async function GET(request: Request) {
  try { await requireAuth(request); } catch (error) { return authRouteError(error, {}); }
  const key = keyFrom(request);
  if (!safeKey(key)) return Response.json({ error: "附件引用无效。" }, { status: 400 });
  try {
    const auth = await requireAuth(request);
    await withPostgresTransaction(async client => { await lockWriteSession(client, auth); await authorizeAttachmentRead(client, auth, key); });
    const response = await proxy(`/internal/attachments?key=${encodeURIComponent(key)}`);
    if (!response.ok) return Response.json({ error: await errorFrom(response, "图片读取失败。") }, { status: response.status === 401 ? 503 : response.status });
    const headers: Record<string, string> = { "content-type": response.headers.get("content-type") || "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff" };
    const contentLength = response.headers.get("content-length");
    if (contentLength) headers["content-length"] = contentLength;
    return new Response(response.body, { headers });
  } catch (error) {
    return handleRouteError(error, {});
  }
}

export async function DELETE(request: Request) {
  const key = keyFrom(request);
  if (!safeKey(key)) return Response.json({ error: "附件引用无效。" }, { status: 400 });
  try {
    const auth = await requireWriteAccess(request);
    await withPostgresTransaction(async client => { await lockWriteSession(client, auth); await deleteAttachment(client, auth, key); });
    return Response.json({ ok: true });
  }
  catch (error) { return handleRouteError(error, {}); }
}
