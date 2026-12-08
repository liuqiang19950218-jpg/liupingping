import { handleRouteError } from "../../../lib/server/recon/errors";
import { readScope } from "../../../lib/server/auth/context";
import { listQuarters } from "../../../lib/server/recon/recon";
import { sanitizePostgresError } from "../../../db/postgres";
import { requireModuleRead } from "../../../lib/server/auth/guard";

export const runtime = "nodejs";

const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type",
};

export async function GET(request: Request) {
  try {
    const readModule = new URL(request.url).searchParams.get("purpose") === "operational" ? "quarterly_detail" : "global_reconciliation_dashboard";
    const auth = await requireModuleRead(request, readModule);
    const quarters = await listQuarters(readScope(auth, readModule));
    return Response.json({ quarters }, { headers: corsHeaders });
  } catch (error) {
    return handleRouteError(error, corsHeaders);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders });
}
