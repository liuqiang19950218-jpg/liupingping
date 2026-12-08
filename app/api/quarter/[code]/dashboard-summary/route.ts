import { getRegionSummary } from "../../../../../lib/server/recon/dashboard-summary";
import { getQuarter, isValidQuarterCode } from "../../../../../lib/server/recon/recon";
import { requireModuleRead } from "../../../../../lib/server/auth/guard";
import { handleRouteError } from "../../../../../lib/server/recon/errors";

export const runtime = "nodejs";
type Context = { params: Promise<{ code: string }> };
export async function GET(request: Request, context: Context) {
  const { code } = await context.params;
  if (!isValidQuarterCode(code)) return Response.json({ code: "INVALID_INPUT" }, { status: 400 });
  try {
    await requireModuleRead(request, "global_reconciliation_dashboard");
    if (!await getQuarter(code)) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
    return Response.json({ quarter: code, regions: await getRegionSummary(code) }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleRouteError(error, { "cache-control": "no-store" }); }
}
