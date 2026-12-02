import { getSpdGlobalSummary } from "../../../../../lib/server/recon/spd-summary";
import { withPostgresClient } from "../../../../../db/postgres";
import { buildGlobalDisplay } from "../../../../../lib/dashboard-display";
import { readCockpitSnapshot } from "../../../../../lib/server/recon/cockpit-read-snapshot.mjs";
import { requireModuleRead } from "../../../../../lib/server/auth/guard";
import { handleRouteError } from "../../../../../lib/server/recon/errors";
import {
  getDifferenceItemsByQuarter,
  getFollowupsByQuarter,
  getMaterialStatusByQuarter,
  getQuarter,
  getReconciliations,
  isValidQuarterCode,
} from "../../../../../lib/server/recon/recon";

export const runtime = "nodejs";
const headers = { "cache-control": "no-store" };
const all = { kind: "ALL" } as const;
type Context = { params: Promise<{ code: string }> };
type PostgresClient = Parameters<Parameters<typeof withPostgresClient>[0]>[0];

export async function GET(request: Request, context: Context) {
  const { code } = await context.params;
  if (!isValidQuarterCode(code)) return Response.json({ code: "INVALID_INPUT" }, { status: 400, headers });
  try {
    await requireModuleRead(request, "global_reconciliation_dashboard");
    if (!await getQuarter(code)) return Response.json({ code: "NOT_FOUND" }, { status: 404, headers });
    const { reconciliations, differences, materials } = await readCockpitSnapshot(withPostgresClient, {
      reconciliations: (client: PostgresClient) => getReconciliations(code, all, client),
      differences: (client: PostgresClient) => getDifferenceItemsByQuarter(code, all, client),
      followups: (client: PostgresClient) => getFollowupsByQuarter(code, all, client),
      materials: (client: PostgresClient) => getMaterialStatusByQuarter(code, all, client),
      regionNames: async (client: PostgresClient) => {
        const result = await client.query("SELECT name FROM recon.regions ORDER BY name");
        return result.rows.map((row: { name: string }) => String(row.name));
      },
    });
    const globalSpd = await getSpdGlobalSummary(code);
    const spd = { quarter: code, count: globalSpd.summary.spdConfirmation.total, summary: globalSpd.summary, items: [] };
    const display = buildGlobalDisplay(reconciliations, materials, differences, spd, code);
    return Response.json({ quarter: code, ...display }, { headers });
  } catch (error) { return handleRouteError(error, headers); }
}
