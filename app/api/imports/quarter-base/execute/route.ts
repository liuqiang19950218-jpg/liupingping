import { requireAdmin, requireSameOrigin } from "../../../../../lib/server/auth/guard";
import { executeBase } from "../../../../../lib/server/recon/base-imports";
import { handleRouteError, readJsonBody } from "../../../../../lib/server/recon/errors";
export const runtime = "nodejs";
export async function POST(request: Request) {
  try { await requireAdmin(request); requireSameOrigin(request); } catch (error) { return handleRouteError(error, {}); }
 try { const body=await readJsonBody(request); return Response.json(await executeBase(await requireAdmin(request), "NEW_QUARTER_BASE",String(body.quarter??""),body as Parameters<typeof executeBase>[3]),{status:201}); } catch(error) { return handleRouteError(error, {}); } }
