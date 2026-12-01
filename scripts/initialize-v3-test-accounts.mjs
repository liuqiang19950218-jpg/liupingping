// Initialize only the dedicated V3 test database. Never accepts DATABASE_URL.
import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { connectVerified, requiredRole, safeFailure } from "./v3-test-db-target.mjs";

const expected = new Map([
  ["REGION_ANHUI", "安徽"], ["REGION_NANJING", "南京"],
  ["REGION_NANTONG", "南通"], ["REGION_SUZHOU", "苏州"],
  ["REGION_WUXI", "无锡"], ["REGION_BLOOD_STATION", "血站"],
  ["REGION_LIANYUNGANG", "连云港"], ["REGION_SUQIAN", "宿迁"],
  ["REGION_HUAIAN", "淮安"], ["REGION_YANGZHOU", "扬州"],
  ["REGION_CHANGZHOU", "常州"], ["REGION_ZHENJIANG", "镇江"],
  ["REGION_TAIZHOU", "泰州"], ["REGION_XUZHOU", "徐州"],
  ["ADMIN", null],
]);

function hiddenPassword(label) {
  return new Promise((resolve, reject) => {
    const bytes = [];
    process.stdout.write(`${label} 密码（输入不回显）: `);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const finish = (error, value) => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\n");
      if (error) reject(error); else resolve(value);
    };
    const onData = (chunk) => {
      for (const byte of chunk) {
        if (byte === 3) { finish(new Error("用户取消")); return; }
        if (byte === 13 || byte === 10) {
          finish(null, Buffer.from(bytes).toString("utf8")); return;
        }
        if (byte === 8 || byte === 127) bytes.pop();
        else bytes.push(byte);
      }
    };
    process.stdin.on("data", onData);
  });
}

const scrypt = promisify(scryptCallback);
async function hashPassword(password) {
  if (password.length < 12 || password.length > 1024)
    throw new Error("密码长度必须为 12 至 1024 个字符");
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const result = `scrypt$16384$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
  key.fill(0);
  return result;
}

export async function initializeV3TestAccounts() {
  if (!process.stdin.isTTY || !process.stdin.setRawMode)
    throw new Error("必须在交互终端输入密码；不接受管道、命令参数或文件中的密码");
  const migrationRole = requiredRole("V3_TEST_MIGRATION_ROLE");
  const { client, role } = await connectVerified("V3_TEST_MIGRATION_DATABASE_URL");
  let inTransaction = false;
  try {
    if (role !== migrationRole) throw new Error("账号初始化连接角色不匹配");
    const permission = (await client.query(`SELECT
      has_schema_privilege(current_user,'recon','USAGE') AS schema_use,
      has_table_privilege(current_user,'recon.auth_accounts','SELECT') AS account_read,
      has_column_privilege(current_user,'recon.auth_accounts','password_hash','UPDATE') AS password_write,
      has_column_privilege(current_user,'recon.auth_accounts','password_changed_at','UPDATE') AS password_time_write,
      has_column_privilege(current_user,'recon.auth_accounts','updated_at','UPDATE') AS updated_time_write,
      has_table_privilege(current_user,'recon.auth_audit_logs','INSERT') AS audit_write,
      has_sequence_privilege(current_user,'recon.auth_audit_logs_id_seq','USAGE') AS audit_sequence_use,
      r.rolcanlogin, r.rolsuper, r.rolcreatedb, r.rolcreaterole,
      r.rolreplication, r.rolbypassrls
      FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
    if (!permission || !permission.rolcanlogin ||
        ["schema_use", "account_read", "password_write", "password_time_write",
          "updated_time_write", "audit_write", "audit_sequence_use"].some((key) => permission[key] !== true) ||
        ["rolsuper", "rolcreatedb", "rolcreaterole", "rolreplication", "rolbypassrls"]
          .some((key) => permission[key] !== false))
      throw new Error("账号初始化角色或对象权限不足或过宽");
    const rows = (await client.query(
      "SELECT account_id,account_type,region_name,password_hash FROM recon.auth_accounts ORDER BY account_id",
    )).rows;
    if (rows.length !== expected.size || rows.some((row) =>
      !expected.has(row.account_id) || expected.get(row.account_id) !== row.region_name ||
      row.account_type !== (row.account_id === "ADMIN" ? "ADMIN_ACCOUNT" : "REGION_ACCOUNT"))) {
      throw new Error("15 个测试账号的迁移种子与预期不一致");
    }
    const hashes = new Map();
    for (const row of rows.filter((item) => item.password_hash === null)) {
      const password = await hiddenPassword(row.account_id);
      hashes.set(row.account_id, await hashPassword(password));
    }
    await client.query("BEGIN");
    inTransaction = true;
    await client.query("SELECT pg_advisory_xact_lock(hashtext('v3_test_account_init'))");
    const locked = (await client.query(
      "SELECT account_id,account_type,region_name FROM recon.auth_accounts ORDER BY account_id FOR UPDATE",
    )).rows;
    if (locked.length !== expected.size || locked.some((row) =>
      !expected.has(row.account_id) || expected.get(row.account_id) !== row.region_name ||
      row.account_type !== (row.account_id === "ADMIN" ? "ADMIN_ACCOUNT" : "REGION_ACCOUNT"))) {
      throw new Error("事务内账号种子校验失败");
    }
    let initialized = 0;
    for (const [accountId, hash] of hashes) {
      const result = await client.query(
        "UPDATE recon.auth_accounts SET password_hash=$2,password_changed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE account_id=$1 AND password_hash IS NULL RETURNING account_id",
        [accountId, hash],
      );
      if (result.rowCount) {
        await client.query(
          "INSERT INTO recon.auth_audit_logs(actor_account_id,action,target_account_id,result,details) VALUES(NULL,'INITIAL_PASSWORD',$1,'success',jsonb_build_object('environment','v3_test','database_role',current_user))",
          [accountId],
        );
        initialized++;
      }
    }
    await client.query("COMMIT");
    inTransaction = false;
    console.log(`测试账号密码初始化完成；本次新增 ${initialized} 个，已初始化账号保持不变。`);
  } catch (error) {
    if (inTransaction) await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await initializeV3TestAccounts();
  } catch (error) {
    console.error(`测试账号初始化失败；${safeFailure(error)}`);
    process.exitCode = 1;
  }
}
