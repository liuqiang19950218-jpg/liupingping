import { getSpdGlobalSummary, type SpdGlobalSummary } from "../../../../../lib/server/recon/spd-summary";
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
    const auth = await requireModuleRead(request, "global_reconciliation_dashboard");
    if (!await getQuarter(code)) return Response.json({ code: "NOT_FOUND" }, { status: 404, headers });
    const { reconciliations, differences, materials, followups, spdSummary: globalSpd } = await readCockpitSnapshot(withPostgresClient, {
      reconciliations: (client: PostgresClient) => getReconciliations(code, all, auth, client),
      differences: (client: PostgresClient) => getDifferenceItemsByQuarter(code, all, client),
      followups: (client: PostgresClient) => getFollowupsByQuarter(code, all, client),
      materials: (client: PostgresClient) => getMaterialStatusByQuarter(code, all, client),
      regionNames: async (client: PostgresClient) => {
        const result = await client.query("SELECT name FROM recon.regions ORDER BY name");
        return result.rows.map((row: { name: string }) => String(row.name));
      },
      spdSummary: (client: PostgresClient) => getSpdGlobalSummary(code, client),
    });
    const checkedSpd = globalSpd as SpdGlobalSummary;
    const spd = { quarter: code, count: checkedSpd.summary.spdConfirmation.total, summary: checkedSpd.summary, items: [] };
    const display = buildGlobalDisplay(reconciliations, materials, differences, spd, code, followups);
    display.special.collection = display.special.collection.map((item) => {
      if (item.kind !== "spd" && item.kind !== "stock") return item;
      return { ...item, followRegions: checkedSpd.regions.map((row) => ({
        name: row.region,
        rate: (item.kind === "spd" ? row.spdConfirmation : row.spdInventoryConfirmation).submissionRate ?? 0,
      })).filter((row) => row.rate < 100).sort((a, b) => b.rate - a.rate) };
    });
    return Response.json({ quarter: code, ...display }, { headers });
  } catch (error) { return handleRouteError(error, headers); }
}
