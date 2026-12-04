import { requireSameOrigin } from "../../../../lib/server/auth/guard";
import { handleRouteError } from "../../../../lib/server/recon/errors";
import { revokeSession } from "../../../../lib/server/auth/accounts";
import { readSession } from "../session";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const user = await readSession(request.headers.get("cookie"));
  return Response.json({ user: user ? { accountId: user.accountId, name: user.accountName, accountType: user.accountType, regionScope: user.regionScope } : null });
}

export async function DELETE(request: Request) {
  try { requireSameOrigin(request); } catch (error) { return handleRouteError(error, {}); }
  await revokeSession(request.headers.get("cookie"), "logout");
  const response = Response.json({ ok: true });
  response.headers.append("Set-Cookie", `recon_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${new URL(request.url).protocol === "https:" ? "; Secure" : ""}`);
  return response;
}
