import { withPostgresClient } from "../../../db/postgres";

export function spdSummaryFromCounts(total: number, submitted: number) {
  return { total, submitted, unsubmitted: total - submitted, submissionRate: total ? Number((submitted / total * 100).toFixed(1)) : null };
}

// Match the exact whitespace removed by the original String.trim() rule.
const JS_TRIM_CHARACTERS = "\t\n\u000b\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

// Global aggregation only: SQL never selects customer names, IDs or raw SPD rows.
type PostgresClient = Parameters<Parameters<typeof withPostgresClient>[0]>[0];
export async function getSpdGlobalSummary(code: string, snapshotClient?: PostgresClient) {
  const read = async (client: PostgresClient) => {
    const result = await client.query(`
      SELECT s.region_raw AS region, COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE btrim(s.spd_confirmation_raw, $2::text) <> '')::int AS confirmation_submitted,
        COUNT(*) FILTER (WHERE btrim(s.spd_inventory_confirmation_raw, $2::text) <> '')::int AS inventory_submitted
      FROM recon.spd_dashboard_rows s JOIN recon.quarters q ON q.id=s.quarter_id
      WHERE q.code=$1 AND s.deleted_at IS NULL
      GROUP BY s.region_raw ORDER BY s.region_raw`, [code, JS_TRIM_CHARACTERS]);
    const regions: Array<{ region: string; spdConfirmation: ReturnType<typeof spdSummaryFromCounts>; spdInventoryConfirmation: ReturnType<typeof spdSummaryFromCounts> }> = result.rows.map((row: { region: string | null; total: number; confirmation_submitted: number; inventory_submitted: number }) => ({
      region: row.region ?? "未填写",
      spdConfirmation: spdSummaryFromCounts(Number(row.total), Number(row.confirmation_submitted)),
      spdInventoryConfirmation: spdSummaryFromCounts(Number(row.total), Number(row.inventory_submitted)),
    }));
    const total = regions.reduce((n, row) => n + row.spdConfirmation.total, 0);
    return { regions, summary: {
      spdConfirmation: spdSummaryFromCounts(total, regions.reduce((n, row) => n + row.spdConfirmation.submitted, 0)),
      spdInventoryConfirmation: spdSummaryFromCounts(total, regions.reduce((n, row) => n + row.spdInventoryConfirmation.submitted, 0)),
    } };
  };
  return snapshotClient ? read(snapshotClient) : withPostgresClient(read);
}
export type SpdGlobalSummary = Awaited<ReturnType<typeof getSpdGlobalSummary>>;
