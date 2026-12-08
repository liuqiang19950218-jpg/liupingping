import { readScope } from "../../../lib/server/auth/context";
import { requireModuleRead } from "../../../lib/server/auth/guard";
import { requireAuth } from "../../../lib/server/auth/guard";
import { handleRouteError as authRouteError } from "../../../lib/server/recon/errors";
import { sanitizePostgresError } from "../../../db/postgres";
import { listHistoricalSettlementSnapshots } from "../../../lib/server/recon/historical-settlement-snapshots";

export const runtime = "nodejs";

const corsHeaders = {
  "cache-control": "no-store",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type",
};

// Intentionally read-only: historical snapshots are sealed management facts.
export async function GET(request: Request) {
  try { await requireAuth(request); } catch (error) { return authRouteError(error, {}); }
  try {
    return Response.json(await listHistoricalSettlementSnapshots(readScope(await requireModuleRead(request, "global_reconciliation_dashboard"), "global_reconciliation_dashboard")), { headers: corsHeaders });
  } catch (error) {
    return authRouteError(error, corsHeaders);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders });
}
