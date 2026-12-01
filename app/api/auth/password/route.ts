import { changeOwnPassword } from "../../../../lib/server/auth/accounts";
import { requireWriteAccess } from "../../../../lib/server/auth/guard";
import { handleRouteError, readJsonBody } from "../../../../lib/server/recon/errors";
export const runtime = "nodejs";
export async function POST(request: Request) {
  try {
    const auth = await requireWriteAccess(request);
    const body = await readJsonBody(request);
    if (typeof body.currentPassword !== "string" || typeof body.newPassword !== "string")
      return Response.json({ error: "密码格式无效", code: "INVALID_INPUT" }, { status: 400 });
    await changeOwnPassword(auth, body.currentPassword, body.newPassword);
    return Response.json({ ok: true });
  } catch (error) { return handleRouteError(error, {}); }
}
