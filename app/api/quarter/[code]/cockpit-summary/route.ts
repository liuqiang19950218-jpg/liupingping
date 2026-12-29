import { readScope, regionFilter } from "../../../../../lib/server/auth/context";
import { cockpitAging } from "../../../../../lib/dashboard-display";
import { withPostgresClient } from "../../../../../db/postgres";
import { aggregateCockpit, canUseCockpitFilters } from "../../../../../lib/cockpit-global-aggregate.mjs";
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
type Context = { params: Promise<{ code: string }> };
type PostgresClient = Parameters<Parameters<typeof withPostgresClient>[0]>[0];

export async function GET(request: Request, context: Context) {
  const { code } = await context.params;
  if (!isValidQuarterCode(code)) return Response.json({ code: "INVALID_INPUT" }, { status: 400, headers });
  try {
    const auth = await requireModuleRead(request, "management_cockpit");
    const scope = readScope(auth, "management_cockpit");
    const query = new URL(request.url).searchParams;
    const filters = {
      region: query.get("region") ?? "全部",
      accountSet: query.get("accountSet") ?? "全部",
      owner: query.get("owner") ?? "全部",
      customer: query.get("customer") ?? "",
      cleared: query.get("cleared") ?? "全部",
      follow: query.get("follow") ?? "全部",
    };
    if (Object.values(filters).some((value) => value.length > 120) ||
      !["全部", "已对清", "未对清"].includes(filters.cleared) ||
      !["全部", "pending", "closed", "reopened"].includes(filters.follow)) {
      return Response.json({ code: "INVALID_FILTER" }, { status: 400, headers });
    }
    if (!canUseCockpitFilters(auth, filters)) {
      return Response.json({ code: "FORBIDDEN", error: "区域账号仅能对本区域使用细分筛选" }, { status: 403, headers });
    }
    if (!await getQuarter(code)) return Response.json({ code: "NOT_FOUND" }, { status: 404, headers });
    // Every read uses the server session scope before aggregation. Arbitrary
    // filter parameters cannot widen the cockpit to another region.
    const customerScope = auth.accountType === "ADMIN_ACCOUNT" ? null :
      auth.regionScope.kind === "SELECTED" ? [...auth.regionScope.regions] : [];
    const { reconciliations, differences, followups, materials, regionNames } = await readCockpitSnapshot(withPostgresClient, {
      reconciliations: (client: PostgresClient) => getReconciliations(code, scope, auth, client),
      differences: (client: PostgresClient) => getDifferenceItemsByQuarter(code, scope, client),
      followups: (client: PostgresClient) => getFollowupsByQuarter(code, scope, client),
      materials: (client: PostgresClient) => getMaterialStatusByQuarter(code, scope, client),
      regionNames: async (client: PostgresClient) => {
        const filter = regionFilter(scope, "name", 1);
        const result = await client.query(`SELECT name FROM recon.regions WHERE ${filter.sql} ORDER BY name`, filter.params);
        return result.rows.map((row: { name: string }) => String(row.name));
      },
    });
    let eligibleIds = new Set<string>();
    const summary = aggregateCockpit({ reconciliations, differences, followups, materials, regionNames, filters, customerScope, onEligible: (rows: { id: string }[]) => { eligibleIds = new Set(rows.map((row) => row.id)); } });
    const aging = cockpitAging(reconciliations.filter((row: { id: string }) => eligibleIds.has(row.id)), differences, code);
    return Response.json({ quarter: code, ...summary, aging }, { headers });
  } catch (error) { return handleRouteError(error, headers); }
}
