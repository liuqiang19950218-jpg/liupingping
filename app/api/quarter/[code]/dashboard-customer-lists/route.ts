import { withPostgresClient } from "../../../../../db/postgres";
import { buildDashboardCustomerLists } from "../../../../../lib/dashboard-customer-lists";
import { requireModuleRead } from "../../../../../lib/server/auth/guard";
import { handleRouteError } from "../../../../../lib/server/recon/errors";
import { readCockpitSnapshot } from "../../../../../lib/server/recon/cockpit-read-snapshot.mjs";
import { getQuarter, getReconciliations, getMaterialStatusByQuarter, getDifferenceItemsByQuarter, isValidQuarterCode } from "../../../../../lib/server/recon/recon";

export const runtime = "nodejs";
const headers = { "cache-control": "no-store" };
const all = { kind: "ALL" } as const;
type Client = Parameters<Parameters<typeof withPostgresClient>[0]>[0];

export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
  const { code } = await context.params;
  try {
    const auth = await requireModuleRead(request, "global_reconciliation_dashboard");
    if (!isValidQuarterCode(code)) return Response.json({ code: "INVALID_INPUT" }, { status: 400, headers });
    if (!await getQuarter(code)) return Response.json({ code: "NOT_FOUND" }, { status: 404, headers });
    const { reconciliations, materials, differences } = await readCockpitSnapshot(withPostgresClient, {
      reconciliations: (client: Client) => getReconciliations(code, all, auth, client),
      materials: (client: Client) => getMaterialStatusByQuarter(code, all, client),
      differences: (client: Client) => getDifferenceItemsByQuarter(code, all, client),
      followups: async () => [],
      regionNames: async () => [],
    });
    return Response.json({ quarter: code, ...buildDashboardCustomerLists(reconciliations, materials, differences, code) }, { headers });
  } catch (error) { return handleRouteError(error, headers); }
}
