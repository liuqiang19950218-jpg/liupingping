import type { SqlClient } from "./write-policy";
import { canDeleteRecord, canEditRegion, type AuthContext } from "./context";
import { ApiError } from "../recon/errors";
import { authorizeReconciliation } from "./write-policy";

export async function authorizeAttachmentRead(client: SqlClient, auth: AuthContext, key: string) {
  // Existing attachments are resolved through their persisted business parent.
  // Unknown keys are never exposed just because the caller knows a filename.
  const result = await client.query(`
    SELECT reg.name AS region FROM recon.reconciliations r
    JOIN recon.customers c ON c.id=r.customer_id LEFT JOIN recon.regions reg ON reg.id=c.region_id
    WHERE EXISTS (SELECT 1 FROM recon.account_attachments a WHERE a.reconciliation_id=r.id AND a.object_key=$1 AND a.deleted_at IS NULL)
       OR EXISTS (SELECT 1 FROM recon.difference_items d WHERE d.reconciliation_id=r.id AND d.deleted_at IS NULL AND d.attachment_keys ? $1
         AND NOT EXISTS (SELECT 1 FROM recon.account_attachments a WHERE a.object_key=$1 AND a.deleted_at IS NOT NULL))`, [key]);
  if (!result.rows.some(row => canEditRegion(auth, row.region)))
    throw new ApiError(403, "FORBIDDEN", "无权访问该附件");
}

export async function validateAttachmentReferences(client: SqlClient, reconciliationId: string, keys: string[]) {
  for (const key of keys) {
    const result = await client.query(`SELECT 1 FROM recon.reconciliations r WHERE r.id=$2 AND
      (EXISTS (SELECT 1 FROM recon.account_attachments a WHERE a.reconciliation_id=r.id AND a.object_key=$1 AND a.deleted_at IS NULL)
       OR EXISTS (SELECT 1 FROM recon.difference_items d WHERE d.reconciliation_id=r.id AND d.deleted_at IS NULL AND d.attachment_keys ? $1
         AND NOT EXISTS (SELECT 1 FROM recon.account_attachments a WHERE a.object_key=$1 AND a.deleted_at IS NOT NULL)))`, [key,reconciliationId]);
    if (!result.rowCount) throw new ApiError(403, "FORBIDDEN", "附件不属于该对账记录或已删除");
  }
}

export async function deleteAttachment(client: SqlClient, auth: AuthContext, key: string) {
  const found = await client.query("SELECT reconciliation_id FROM recon.account_attachments WHERE object_key=$1 AND deleted_at IS NULL", [key]);
  if (!found.rowCount) throw new ApiError(403, "FORBIDDEN", "附件归属未确认，禁止删除历史附件");
  const region = await authorizeReconciliation(client, auth, found.rows[0].reconciliation_id);
  const result = await client.query("SELECT to_jsonb(a) AS snapshot FROM recon.account_attachments a WHERE object_key=$1 AND deleted_at IS NULL FOR UPDATE", [key]);
  if (!result.rowCount) throw new ApiError(404, "NOT_FOUND", "附件已删除");
  const snapshot = result.rows[0].snapshot;
  if (!canDeleteRecord(auth,region,snapshot.created_by_account_id)) throw new ApiError(403,"FORBIDDEN","只能删除本账号创建的附件");
  await client.query("UPDATE recon.account_attachments SET deleted_at=clock_timestamp(),deleted_by_account_id=$2,deleted_reason='user_requested' WHERE object_key=$1", [key,auth.accountId]);
  await client.query("INSERT INTO recon.auth_audit_logs(actor_account_id,action,target_session_id,result,details) VALUES($1,'ATTACHMENT_SOFT_DELETE',$2,'success',$3::jsonb)", [auth.accountId,auth.sessionId,JSON.stringify({key,region,reason:"user_requested",snapshot,bytesRetained:true})]);
}
