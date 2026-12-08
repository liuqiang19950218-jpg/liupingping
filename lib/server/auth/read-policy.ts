import { withPostgresClient } from "../../../db/postgres";
import { ApiError } from "../recon/errors";
import { canEditRegion, type AuthContext } from "./context";

// Explicit object-level denial. Subsequent data reads still apply their SQL
// session predicate, so a concurrent ownership change cannot expose another region.
export async function requireReconciliationRead(auth: AuthContext, quarter: string, id: string) {
  return withPostgresClient(async (client) => {
    const result = await client.query(
      `SELECT reg.name AS region FROM recon.reconciliations r
       JOIN recon.quarters q ON q.id=r.quarter_id
       JOIN recon.customers c ON c.id=r.customer_id
       LEFT JOIN recon.regions reg ON reg.id=c.region_id
       WHERE r.id=$1 AND q.code=$2`, [id, quarter],
    );
    if (!result.rowCount) throw new ApiError(404, "NOT_FOUND", "对账记录不存在于该季度");
    if (!canEditRegion(auth, result.rows[0].region))
      throw new ApiError(403, "FORBIDDEN", "只能查看所属区域客户明细");
  });
}
