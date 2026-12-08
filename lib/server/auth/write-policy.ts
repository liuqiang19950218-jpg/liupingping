export type SqlClient = { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null; rows: Record<string, any>[] }> };
import { withPostgresTransaction } from "../../../db/postgres";
import { ApiError } from "../recon/errors";
import { accountRegion, canDeleteRecord, canEditRegion, type AuthContext } from "./context";

// Lock order: account -> session -> business parent -> child. Revocation takes
// conflicting locks, so a committed revocation cannot be followed by a write
// using a context checked before that revocation.
export async function lockWriteSession(client: SqlClient, auth: AuthContext): Promise<void> {
  const account = await client.query(
    "SELECT account_id, account_type, region_name, active FROM recon.auth_accounts WHERE account_id=$1 FOR SHARE",
    [auth.accountId],
  );
  const row = account.rows[0];
  if (!row?.active || row.account_type !== auth.accountType ||
      (auth.accountType === "ADMIN_ACCOUNT" ? auth.accountId !== "ADMIN" :
        row.region_name !== accountRegion(auth.accountId))) {
    throw new ApiError(401, "UNAUTHENTICATED", "账号已失效，请重新登录");
  }
  const session = await client.query(
    "SELECT id FROM recon.auth_sessions WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE",
    [auth.sessionId, auth.accountId],
  );
  if (!session.rowCount) throw new ApiError(401, "UNAUTHENTICATED", "会话已撤销或过期");
  await client.query("SELECT set_config('recon.actor_account_id',$1,true), set_config('recon.data_source',$2,true)", [auth.accountId, creationSource(auth)]);
}

export async function withAdminTransaction<T>(auth: AuthContext, callback: (client: SqlClient) => Promise<T>) {
  requireAdminContext(auth);
  return withPostgresTransaction(async (client) => {
    await lockWriteSession(client, auth);
    await client.query("SELECT set_config('recon.data_source','administrator_upload',true)");
    return callback(client);
  });
}

export async function authorizeReconciliation(client: SqlClient, auth: AuthContext, id: string) {
  const result = await client.query(
    `SELECT reg.name AS region FROM recon.reconciliations r
     JOIN recon.customers c ON c.id=r.customer_id
     LEFT JOIN recon.regions reg ON reg.id=c.region_id
     WHERE r.id=$1 FOR UPDATE OF r`, [id],
  );
  if (!result.rowCount) throw new ApiError(404, "NOT_FOUND", "对账记录不存在");
  if (!canEditRegion(auth, result.rows[0].region))
    throw new ApiError(403, "FORBIDDEN", "只能修改所属区域数据");
  return result.rows[0].region as string | null;
}

export function requireAdminContext(auth: AuthContext) {
  if (auth.accountType !== "ADMIN_ACCOUNT")
    throw new ApiError(403, "FORBIDDEN", "无区域归属的数据仅管理员可修改");
}

export function creationSource(auth: AuthContext) {
  return auth.accountType === "ADMIN_ACCOUNT" ? "admin_manual" : "region_account_manual";
}

export async function softDelete(
  client: SqlClient, auth: AuthContext,
  table: "difference_items" | "followup_items" | "material_status",
  id: string, region: string | null, reason = "user_requested",
) {
  const result = await client.query(`SELECT to_jsonb(t) AS snapshot FROM recon.${table} t WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [id]);
  if (!result.rowCount) throw new ApiError(404, "NOT_FOUND", "记录不存在或已删除");
  const snapshot = result.rows[0].snapshot;
  if (!canDeleteRecord(auth, region, snapshot.created_by_account_id, snapshot.data_source))
    throw new ApiError(403, "FORBIDDEN", "只能删除本区域且由本账号创建的数据");
  // Child events and attachment references remain stored; snapshot contains the
  // parent preimage and all events, so the deletion is recoverable.
  const events = table === "followup_items"
    ? (await client.query("SELECT to_jsonb(e) AS snapshot FROM recon.followup_events e WHERE followup_item_id=$1 ORDER BY id", [id])).rows.map((r) => r.snapshot)
    : [];
  await client.query(`UPDATE recon.${table} SET deleted_at=clock_timestamp(),deleted_by_account_id=$2,deleted_reason=$3 WHERE id=$1`, [id, auth.accountId, reason]);
  await client.query(
    `INSERT INTO recon.auth_audit_logs(actor_account_id,action,target_session_id,result,details)
     VALUES($1,'BUSINESS_SOFT_DELETE',$2,'success',$3::jsonb)`,
    [auth.accountId, auth.sessionId, JSON.stringify({ table, id, region, reason, snapshot, events })],
  );
}
