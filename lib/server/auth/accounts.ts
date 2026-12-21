import { isIP } from "node:net";
import { ApiError } from "../recon/errors";
import { lockWriteSession, requireAdminContext } from "./write-policy";
import { withPostgresClient, withPostgresTransaction } from "../../../db/postgres";
import { ADMIN_ACCOUNT_ID, REGION_ACCOUNTS, accountRegion, isRegionAccountId, type AccountType, type AuthContext } from "./context";
import { hashPassword, newOpaqueToken, tokenHash, verifyPassword } from "./password";
import { sessionLifetimeSeconds } from "./session-lifetime";

const WINDOW_MINUTES = 15;
const MAX_FAILURES = 8;
type Row = Record<string, unknown>;

function context(row: Row): AuthContext {
  const accountType = row.account_type as AccountType;
  const accountId = row.account_id as string;
  if (accountType === "ADMIN_ACCOUNT" ? accountId !== ADMIN_ACCOUNT_ID || row.region_name !== null : accountType !== "REGION_ACCOUNT" || !accountRegion(accountId) || row.region_name !== accountRegion(accountId)) throw new ApiError(401, "UNAUTHENTICATED", "账号区域配置无效");
  return { accountId, accountName: row.account_name as string, accountType, regionScope: accountType === "ADMIN_ACCOUNT" ? { kind: "ALL" } : { kind: "SELECTED", regions: [row.region_name as string] }, sessionId: row.session_id as string, authenticated: true };
}

function normalizeAccountId(value: string) {
  const direct = value.trim().toUpperCase();
  if (direct === ADMIN_ACCOUNT_ID || isRegionAccountId(direct)) return direct;
  const byName = [ADMIN_ACCOUNT_ID, ...REGION_ACCOUNTS.map(([id]) => id)].find((id) => (id === ADMIN_ACCOUNT_ID ? "管理员" : accountRegion(id)) === value.trim());
  return byName ?? direct;
}

export async function loginAccount(rawAccountId: string, password: string, ip: string | null, userAgent: string | null, rememberMe = false) {
  const accountId = normalizeAccountId(rawAccountId);
  ip = ip && isIP(ip) ? ip : null;
  if ((accountId !== ADMIN_ACCOUNT_ID && !isRegionAccountId(accountId)) || accountId.length > 80 || password.length > 1024) return { ok: false as const, reason: "INVALID" as const };
  return withPostgresTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [accountId]);
    const blocked = await client.query(`SELECT count(*)::int AS count FROM recon.auth_login_attempts WHERE account_id=$1 AND succeeded=false AND attempted_at > now() - interval '${WINDOW_MINUTES} minutes'`, [accountId]);
    if (Number(blocked.rows[0]?.count ?? 0) >= MAX_FAILURES) return { ok: false as const, reason: "LOCKED" as const };
    const account = await client.query(`SELECT account_id, account_name, account_type, region_name, password_hash, active, session_limit FROM recon.auth_accounts WHERE account_id=$1 FOR UPDATE`, [accountId]);
    const row = account.rows[0] as Row | undefined;
    const accepted = Boolean(row?.active && typeof row.password_hash === "string" && await verifyPassword(password, row.password_hash as string));
    await client.query(`INSERT INTO recon.auth_login_attempts(account_id, ip_address, succeeded) VALUES($1,$2,$3)`, [accountId, ip, accepted]);
    if (!accepted || !row) return { ok: false as const, reason: "INVALID" as const };
    // A successful password check is the trust boundary for a new session.
    // Keep the actor scoped to this transaction, including its audit writes.
    await client.query("SELECT set_config('recon.actor_account_id',$1,true)", [row.account_id]);
    await client.query(`UPDATE recon.auth_sessions SET revoked_at=now(), revoked_reason='expired' WHERE account_id=$1 AND revoked_at IS NULL AND expires_at <= now()`, [accountId]);
    const active = await client.query(`SELECT count(*)::int AS count FROM recon.auth_sessions WHERE account_id=$1 AND revoked_at IS NULL AND expires_at > now()`, [accountId]);
    if (Number(active.rows[0]?.count ?? 0) >= Number(row.session_limit)) return { ok: false as const, reason: "SESSION_LIMIT" as const };
    const token = newOpaqueToken();
    // Start the remembered term when the session is issued, after any lock wait.
    const issuedAt = rememberMe ? "statement_timestamp()" : "now()";
    const session = await client.query(
      `INSERT INTO recon.auth_sessions(account_id, token_hash, expires_at, ip_address, user_agent, created_at)
       VALUES($1,$2,${issuedAt} + $5::integer * interval '1 second',$3,$4,${issuedAt}) RETURNING id::text AS session_id`,
      [accountId, tokenHash(token), ip, userAgent, sessionLifetimeSeconds(rememberMe)],
    );
    await client.query(`INSERT INTO recon.auth_audit_logs(actor_account_id, action, target_account_id, result) VALUES($1,'LOGIN',$1,'success')`, [accountId]);
    return { ok: true as const, token, user: context({ ...row, session_id: session.rows[0].session_id }) };
  });
}

export async function readAuthContext(cookieHeader: string | null): Promise<AuthContext | null> {
  const token = cookieHeader?.match(/(?:^|;\s*)recon_session=([^;]+)/)?.[1];
  if (!token || token.length > 256) return null;
  return withPostgresClient(async (client) => {
    const result = await client.query(`SELECT s.id::text AS session_id,a.account_id,a.account_name,a.account_type,a.region_name FROM recon.auth_sessions s JOIN recon.auth_accounts a ON a.account_id=s.account_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND a.active=true`, [tokenHash(token)]);
    if (!result.rowCount) return null;
    const row = result.rows[0] as Row;
    if (row.account_id !== ADMIN_ACCOUNT_ID && !isRegionAccountId(String(row.account_id))) return null;
    return context(row);
  });
}

export async function revokeSession(cookieHeader: string | null, reason: string) {
  const token = cookieHeader?.match(/(?:^|;\s*)recon_session=([^;]+)/)?.[1];
  if (!token) return;
  await withPostgresTransaction(async (client) => {
    const found = await client.query("SELECT account_id FROM recon.auth_sessions WHERE token_hash=$1", [tokenHash(token)]);
    if (!found.rowCount) return;
    const id = found.rows[0].account_id;
    await client.query("SELECT account_id FROM recon.auth_accounts WHERE account_id=$1 FOR UPDATE", [id]);
    await client.query("SELECT set_config('recon.actor_account_id',$1,true)", [id]);
    const result = await client.query("UPDATE recon.auth_sessions SET revoked_at=clock_timestamp(),revoked_reason=$2 WHERE token_hash=$1 AND revoked_at IS NULL RETURNING id", [tokenHash(token), reason]);
    if (result.rowCount) await client.query("INSERT INTO recon.auth_audit_logs(actor_account_id,action,target_session_id,result) VALUES($1,'LOGOUT',$2,'success')", [id, result.rows[0].id]);
  });
}

export async function setAccountPassword(accountId: string, password: string, actor: AuthContext) {
  const passwordHash = await hashPassword(password);
  return withPostgresTransaction(async (client) => {
    requireAdminContext(actor);
    await client.query("SELECT account_id FROM recon.auth_accounts WHERE account_id=ANY($1::text[]) ORDER BY account_id FOR UPDATE", [[actor.accountId, accountId]]);
    await lockWriteSession(client, actor);
    const result = await client.query(`UPDATE recon.auth_accounts SET password_hash=$2,password_changed_at=now(),updated_at=now() WHERE account_id=$1 RETURNING account_id`, [accountId, passwordHash]);
    if (!result.rowCount) throw new Error("账号不存在");
    await client.query(`UPDATE recon.auth_sessions SET revoked_at=now(),revoked_reason='password_changed' WHERE account_id=$1 AND revoked_at IS NULL`, [accountId]);
    await client.query(`INSERT INTO recon.auth_audit_logs(actor_account_id,action,target_account_id,result) VALUES($1,'PASSWORD_RESET',$2,'success')`, [actor.accountId, accountId]);
  });
}

export async function listAccounts() {
  return withPostgresClient(async (client) => (await client.query(`SELECT a.account_id,a.account_name,a.account_type,a.region_name,a.active,a.session_limit,a.password_changed_at,count(s.id)::int AS active_sessions FROM recon.auth_accounts a LEFT JOIN recon.auth_sessions s ON s.account_id=a.account_id AND s.revoked_at IS NULL AND s.expires_at>now() GROUP BY a.account_id ORDER BY a.account_type DESC,a.account_name`)).rows);
}

export async function updateAccount(accountId: string, active: boolean | undefined, sessionLimit: number | undefined, actor: AuthContext) {
  if (accountId === ADMIN_ACCOUNT_ID && active === false) throw new Error("管理员账号不能停用");
  if (sessionLimit !== undefined && ![5, 6, 7].includes(sessionLimit)) throw new Error("并发上限只能是 5、6 或 7");
  return withPostgresTransaction(async (client) => {
    requireAdminContext(actor);
    await client.query("SELECT account_id FROM recon.auth_accounts WHERE account_id=ANY($1::text[]) ORDER BY account_id FOR UPDATE", [[actor.accountId, accountId]]);
    await lockWriteSession(client, actor);
    const result = await client.query(`UPDATE recon.auth_accounts SET active=COALESCE($2,active),session_limit=COALESCE($3,session_limit),updated_at=now() WHERE account_id=$1 RETURNING account_id,active,session_limit`, [accountId, active, sessionLimit]);
    if (!result.rowCount) throw new Error("账号不存在");
    if (sessionLimit !== undefined) await client.query(`UPDATE recon.auth_sessions SET revoked_at=clock_timestamp(),revoked_reason=\'limit_reduced\' WHERE id IN (SELECT id FROM recon.auth_sessions WHERE account_id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp() ORDER BY created_at,id OFFSET $2)`, [accountId, sessionLimit]);
    if (active === false) await client.query(`UPDATE recon.auth_sessions SET revoked_at=now(),revoked_reason='account_disabled' WHERE account_id=$1 AND revoked_at IS NULL`, [accountId]);
    await client.query(`INSERT INTO recon.auth_audit_logs(actor_account_id,action,target_account_id,result,details) VALUES($1,'ACCOUNT_UPDATE',$2,'success',jsonb_build_object('active',$3::boolean,'sessionLimit',$4::integer))`, [actor.accountId, accountId, active ?? null, sessionLimit ?? null]);
    return result.rows[0];
  });
}

export async function listAccountSessions(accountId: string) { return withPostgresClient(async (client) => (await client.query(`SELECT id::text AS session_id,created_at,expires_at,last_seen_at,ip_address,user_agent FROM recon.auth_sessions WHERE account_id=$1 AND revoked_at IS NULL AND expires_at>now() ORDER BY created_at DESC`, [accountId])).rows); }
export async function revokeAccountSession(accountId: string, sessionId: string, actor: AuthContext) {
  requireAdminContext(actor);
  return withPostgresTransaction(async (client) => {
    await client.query("SELECT account_id FROM recon.auth_accounts WHERE account_id=ANY($1::text[]) ORDER BY account_id FOR UPDATE", [[actor.accountId, accountId]]);
    await lockWriteSession(client, actor);
    const result = await client.query("UPDATE recon.auth_sessions SET revoked_at=clock_timestamp(),revoked_reason='admin_terminated' WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL RETURNING id", [sessionId, accountId]);
    if (!result.rowCount) throw new ApiError(404, "NOT_FOUND", "会话不存在或已失效");
    await client.query("INSERT INTO recon.auth_audit_logs(actor_account_id,action,target_account_id,target_session_id,result) VALUES($1,'SESSION_TERMINATE',$2,$3,'success')", [actor.accountId, accountId, sessionId]);
  });
}

export async function changeOwnPassword(auth: AuthContext, currentPassword: string, password: string) {
  const passwordHash = await hashPassword(password);
  return withPostgresTransaction(async (client) => {
    const result = await client.query("SELECT password_hash FROM recon.auth_accounts WHERE account_id=$1 FOR UPDATE", [auth.accountId]);
    await lockWriteSession(client, auth);
    if (!result.rows[0]?.password_hash || !await verifyPassword(currentPassword, result.rows[0].password_hash))
      throw new ApiError(403, "FORBIDDEN", "当前密码不正确");
    await client.query("UPDATE recon.auth_accounts SET password_hash=$2,password_changed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE account_id=$1", [auth.accountId, passwordHash]);
    await client.query("UPDATE recon.auth_sessions SET revoked_at=clock_timestamp(),revoked_reason='password_changed' WHERE account_id=$1 AND revoked_at IS NULL", [auth.accountId]);
    await client.query("INSERT INTO recon.auth_audit_logs(actor_account_id,action,target_account_id,result) VALUES($1,'PASSWORD_CHANGE',$1,'success')", [auth.accountId]);
  });
}
