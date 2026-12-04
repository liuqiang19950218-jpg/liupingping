import { listAccounts } from "../../../../lib/server/auth/accounts";
import { requireAdmin } from "../../../../lib/server/auth/guard";
import { handleRouteError } from "../../../../lib/server/recon/errors";
export const runtime="nodejs";
export async function GET(request: Request) { try { await requireAdmin(request); return Response.json({ accounts: await listAccounts() }); } catch(error) { return handleRouteError(error,{}); } }
