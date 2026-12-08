// Candidate for Hermes review. Never run without explicit approval and the
// independently attested V3 test instance. Original migration files stay intact.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { connectVerified, requiredRole, safeFailure } from "./v3-test-db-target.mjs";

const directory = new URL("../infra/postgres/migrations/", import.meta.url);
const candidate = new URL("../infra/postgres/v3-test/012_v3_permissions_trigger_candidate.sql", import.meta.url);
const manifestUrl = new URL("../infra/postgres/v3-test/approved-migrations.json", import.meta.url);
const matrixUrl = new URL("../infra/postgres/v3-test/permission-matrix.json", import.meta.url);
const businessTables = ["quarters", "regions", "account_sets", "customers", "import_batches",
  "reconciliations", "ledger_invoices", "difference_items", "followup_items", "followup_events",
  "material_status", "file_objects", "audit_logs", "legacy_snapshots", "migration_manifests",
  "spd_dashboard_rows", "ledger_datasets", "ledger_verification_entries"];
const foundationTables = ["schema_migrations", "users", "roles", "user_roles", "quarters",
  "regions", "account_sets", "customers", "import_batches", "reconciliations",
  "ledger_invoices", "difference_items", "followup_items", "followup_events",
  "material_status", "file_objects", "audit_logs", "legacy_snapshots", "migration_manifests"];
const provenanceTables = ["quarters", "customers", "regions", "account_sets",
  "reconciliations", "difference_items", "followup_items", "followup_events",
  "material_status", "spd_dashboard_rows", "import_batches", "ledger_datasets",
  "ledger_verification_entries", "account_attachments"];

export function unwrapTransaction(sql) {
  const begin = /^BEGIN;\s*$/m;
  const commit = /^COMMIT;\s*$/m;
  if ((sql.match(/\bBEGIN;\s*$/gm) ?? []).length !== 1 ||
      (sql.match(/\bCOMMIT;\s*$/gm) ?? []).length !== 1 ||
      !begin.test(sql) || !commit.test(sql)) throw new Error("迁移事务边界不符合已审核格式");
  return sql.replace(begin, "").replace(commit, "");
}

async function objectState(client, version) {
  const checks = {
    "001_foundation": [...foundationTables.map((table) => `recon.${table}`), "recon.audit_logs_id_seq"],
    "004_reconciliation_owner_name": ["recon.reconciliations.owner_name"],
    "005_spd_dashboard_dataset": ["recon.spd_dashboard_rows"],
    "006_ledger_verification_runtime": ["recon.ledger_datasets", "recon.ledger_verification_entries"],
    "007_remaining_business_imports": ["recon.spd_dashboard_rows.source_batch_id",
      "index:recon.material_status_batch_unique", "index:recon.import_batches_global_dedup"],
    "008_manual_resolution_status": ["recon.reconciliations.manual_resolution_status",
      "constraint:recon.reconciliations_manual_resolution_status_check"],
    "010_independent_account_authorization": ["recon.auth_accounts", "recon.auth_sessions",
      "recon.auth_login_attempts", "recon.auth_audit_logs", "recon.auth_login_attempts_id_seq",
      "recon.auth_audit_logs_id_seq", "recon.difference_items.deleted_at",
      "recon.followup_items.deleted_at", "recon.material_status.deleted_at"],
    "011_account_write_safety": ["recon.account_attachments", ...provenanceTables.map((table) =>
      `trigger:recon.${table}.v3_record_provenance`)],
    "012_v3_permissions_trigger_candidate": ["recon.reconciliations.source_row_key",
      "privilege:recon.audit_logs_id_seq"],
  }[version];
  if (!checks) throw new Error("未知迁移版本");
  const states = [];
  for (const item of checks) {
    const [kind, path] = item.includes(":") ? item.split(":") : ["object", item];
    let exists;
    if (kind === "object") {
      const parts = path.split(".");
      if (parts.length === 2) exists = (await client.query("SELECT to_regclass($1) IS NOT NULL AS present", [path])).rows[0].present;
      else exists = (await client.query(`SELECT EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema=$1 AND table_name=$2 AND column_name=$3) AS present`, parts)).rows[0].present;
    } else if (kind === "index") {
      exists = (await client.query("SELECT to_regclass($1) IS NOT NULL AS present", [path])).rows[0].present;
    } else if (kind === "constraint") {
      exists = (await client.query(`SELECT EXISTS (SELECT 1 FROM pg_constraint c
        JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname=$1 AND c.conname=$2) AS present`, path.split("."))).rows[0].present;
    } else if (kind === "trigger") {
      const [schema, table, trigger] = path.split(".");
      exists = (await client.query(`SELECT EXISTS (SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=$1 AND c.relname=$2 AND t.tgname=$3 AND NOT t.tgisinternal) AS present`,
      [schema, table, trigger])).rows[0].present;
    } else if (kind === "privilege") {
      exists = (await client.query("SELECT has_sequence_privilege('quarterly_app',$1,'USAGE') AS present", [path])).rows[0].present;
    }
    states.push(Boolean(exists));
  }
  return states;
}

export async function assert008FirstInitialization(client) {
  const missing = await client.query(`SELECT count(*)::int AS count FROM information_schema.columns
    WHERE table_schema='recon' AND table_name='reconciliations'
      AND column_name IN ('source_payload','owner_name')`);
  if (missing.rows[0].count !== 2) throw new Error("008 前置表结构不符合已审核版本");
  const state = await objectState(client, "008_manual_resolution_status");
  if (state.some(Boolean)) throw new Error("008 迁移记录缺失但目标 DDL 已存在");
  for (const table of businessTables) {
    const count = await client.query(`SELECT EXISTS (SELECT 1 FROM recon.${table} LIMIT 1) AS populated`);
    if (count.rows[0].populated) throw new Error("008 只允许已核验的空业务库首次初始化");
  }
}

async function loadManifest() {
  const manifest = JSON.parse(await readFile(manifestUrl, "utf8"));
  if (!Array.isArray(manifest) || manifest.length !== 9 || new Set(manifest.map(x => x.version)).size !== 9)
    throw new Error("迁移清单不完整");
  const expected = ["001", "004", "005", "006", "007", "008", "010", "011", "012"];
  if (manifest.some((x, i) => !x.version.startsWith(`${expected[i]}_`) ||
      !/^[A-F0-9]{64}$/.test(x.sha256))) throw new Error("迁移版本或校验和清单无效");
  for (const entry of manifest) {
    const url = entry.version.startsWith("012_") ? candidate : new URL(`${entry.version}.sql`, directory);
    const bytes = await readFile(url);
    if (createHash("sha256").update(bytes).digest("hex").toUpperCase() !== entry.sha256)
      throw new Error(`迁移 ${entry.version} 文件校验和不一致`);
    entry.sql = unwrapTransaction(bytes.toString("utf8"));
  }
  return manifest;
}

export async function assertPermissionMatrix(client) {
  const matrix = JSON.parse(await readFile(matrixUrl, "utf8"));
  const objects = (await client.query(`SELECT c.relname,c.relkind,owner.rolname AS owner
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_roles owner ON owner.oid=c.relowner
    WHERE n.nspname='recon' AND c.relkind IN ('r','p','S')`)).rows;
  const tables = objects.filter((x) => x.relkind !== "S");
  const sequences = objects.filter((x) => x.relkind === "S");
  const equalNames = (actual, expected) => JSON.stringify(actual.sort()) === JSON.stringify(expected.sort());
  if (!equalNames(tables.map((x) => x.relname), Object.keys(matrix.tables)) ||
      !equalNames(sequences.map((x) => x.relname), Object.keys(matrix.sequences)))
    throw new Error("012 后数据库对象与完整权限矩阵不一致");
  const appRole = requiredRole("V3_TEST_APP_ROLE");
  if (objects.some((x) => x.owner === appRole || x.owner === "quarterly_app"))
    throw new Error("应用角色或权限组不应拥有业务对象");
  for (const role of ["quarterly_app", appRole]) {
    const schema = await client.query(`SELECT has_schema_privilege($1,'recon','USAGE') AS used,
      has_schema_privilege($1,'recon','CREATE') AS created`, [role]);
    if (!schema.rows[0].used || schema.rows[0].created) throw new Error("应用 schema 权限不符合矩阵");
  }
  for (const [table, expected] of Object.entries(matrix.tables)) {
    const object = `recon.${table}`;
    for (const role of ["quarterly_app", appRole])
      for (const [letter, privilege] of [["S","SELECT"],["I","INSERT"],["U","UPDATE"],
        ["D","DELETE"],["T","TRUNCATE"],["R","REFERENCES"],["G","TRIGGER"]]) {
        const allowed = (await client.query("SELECT has_table_privilege($1,$2,$3) AS ok", [role,object,privilege])).rows[0].ok;
        if (allowed !== expected.grant.includes(letter)) throw new Error(`012 权限矩阵不符: ${role} ${table} ${privilege}`);
      }
    const columns = (await client.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema='recon' AND table_name=$1`, [table])).rows;
    if ((expected.update ?? []).some((name) => !columns.some((column) => column.column_name === name)))
      throw new Error(`012 必要更新列缺失: ${table}`);
    for (const { column_name } of columns) {
      for (const role of ["quarterly_app", appRole]) {
        const allowed = (await client.query("SELECT has_column_privilege($1,$2,$3,'UPDATE') AS ok",
          [role,object,column_name])).rows[0].ok;
        if (allowed !== (expected.update ?? []).includes(column_name))
          throw new Error(`012 列级更新矩阵不符: ${role} ${table}.${column_name}`);
      }
    }
  }
  for (const [sequence, expected] of Object.entries(matrix.sequences)) {
    for (const role of ["quarterly_app", appRole])
      for (const privilege of ["USAGE","SELECT","UPDATE"]) {
        const allowed = (await client.query("SELECT has_sequence_privilege($1,$2,$3) AS ok",
          [role,`recon.${sequence}`,privilege])).rows[0].ok;
        if (allowed !== expected[privilege.toLowerCase()]) throw new Error(`012 序列权限矩阵不符: ${role} ${sequence}`);
      }
  }
  const publicAcl = await client.query(`SELECT count(*)::int AS count FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace,
    LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END,c.relowner))) a
    WHERE n.nspname='recon' AND c.relkind IN ('r','p','S') AND a.grantee=0`);
  if (publicAcl.rows[0].count !== 0) throw new Error("PUBLIC 持有 recon 业务对象权限");
  const defaults = await client.query(`SELECT count(*)::int AS count FROM pg_default_acl d,
    LATERAL aclexplode(d.defaclacl) a WHERE d.defaclobjtype IN ('r','S')
      AND (a.grantee=0 OR a.grantee=ANY($1::oid[]))`,
  [(await client.query("SELECT oid FROM pg_roles WHERE rolname=ANY($1::text[])",
    [["quarterly_app",appRole]])).rows.map((row) => row.oid)]);
  if (defaults.rows[0].count !== 0) throw new Error("PUBLIC 或应用角色默认权限超出矩阵");
}

async function assertRecordedMigration(client, entry) {
  const record = await client.query("SELECT 1 FROM recon.schema_migrations WHERE version=$1", [entry.version]);
  const checksum = await client.query("SELECT sha256 FROM recon.migration_checksums WHERE version=$1", [entry.version]);
  if (record.rowCount !== 1 || checksum.rowCount !== 1 || checksum.rows[0].sha256 !== entry.sha256)
    throw new Error("迁移历史或校验和缺失/不一致；需要独立审计，禁止自动补录");
  const state = await objectState(client, entry.version);
  if (state.some((present) => !present)) throw new Error("迁移已记录但目标 DDL 不完整");
  if (entry.version.startsWith("012_")) await assertPermissionMatrix(client);
}

async function assertPreparedRoles(client, migrationRole) {
  const appRole = requiredRole("V3_TEST_APP_ROLE");
  if (new Set([appRole, migrationRole, "quarterly_app"]).size !== 3)
    throw new Error("应用、迁移与权限组角色必须分离");
  const rows = (await client.query(`SELECT rolname,rolcanlogin,rolinherit,rolsuper,
    rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles
    WHERE rolname=ANY($1::text[])`, [[appRole,migrationRole,"quarterly_app"]])).rows;
  const roles = new Map(rows.map((row) => [row.rolname,row]));
  const app = roles.get(appRole), migration = roles.get(migrationRole), group = roles.get("quarterly_app");
  if (!app?.rolcanlogin || !app.rolinherit || !migration?.rolcanlogin || !group || group.rolcanlogin ||
      [app,migration,group].some((role) => role.rolsuper || role.rolcreatedb || role.rolcreaterole ||
        role.rolreplication || role.rolbypassrls))
    throw new Error("迁移前角色属性不符合最小权限矩阵");
  const membership = await client.query(`SELECT m.inherit_option,m.set_option,m.admin_option FROM pg_auth_members m
    JOIN pg_roles g ON g.oid=m.roleid JOIN pg_roles a ON a.oid=m.member
    WHERE g.rolname='quarterly_app' AND a.rolname=$1`, [appRole]);
  if (membership.rowCount !== 1 || !membership.rows[0].inherit_option ||
      membership.rows[0].set_option || membership.rows[0].admin_option)
    throw new Error("应用角色没有安全继承权限组");
  const extra = await client.query(`SELECT count(*)::int AS count FROM pg_auth_members m
    JOIN pg_roles g ON g.oid=m.roleid JOIN pg_roles a ON a.oid=m.member
    WHERE (g.rolname='quarterly_app' OR a.rolname=ANY($1::text[]))
      AND NOT (g.rolname='quarterly_app' AND a.rolname=$2
        AND m.inherit_option AND NOT m.set_option AND NOT m.admin_option)`,
  [[appRole,migrationRole,"quarterly_app"],appRole]);
  if (extra.rows[0].count !== 0) throw new Error("迁移前存在额外角色成员关系");
  const create = await client.query("SELECT has_database_privilege(current_user,current_database(),'CREATE') AS allowed");
  if (!create.rows[0].allowed) throw new Error("迁移角色缺少测试库 CREATE 权限");
  const publicAcl = await client.query(`SELECT
    (SELECT count(*)::int FROM pg_database d, LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
      WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='CREATE') +
    (SELECT count(*)::int FROM pg_namespace n, LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
      WHERE n.nspname='recon' AND a.grantee=0 AND a.privilege_type IN ('USAGE','CREATE')) +
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace,
      LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END,c.relowner))) a
      WHERE n.nspname='recon' AND c.relkind IN ('r','p','S') AND a.grantee=0) AS count`);
  if (publicAcl.rows[0].count !== 0) throw new Error("迁移前 PUBLIC 权限不安全");
  const defaults = await client.query(`SELECT count(*)::int AS count FROM pg_default_acl d,
    LATERAL aclexplode(d.defaclacl) a WHERE d.defaclobjtype IN ('r','S') AND
      (a.grantee=0 OR a.grantee IN
        (SELECT oid FROM pg_roles WHERE rolname=ANY($1::text[])))`,
  [[appRole,"quarterly_app"]]);
  if (defaults.rows[0].count !== 0) throw new Error("迁移前默认表或序列权限不安全");
  const direct = await client.query(`SELECT
    (SELECT count(*)::int FROM pg_namespace n, LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
      WHERE n.nspname='recon' AND a.grantee=(SELECT oid FROM pg_roles WHERE rolname=$1)) +
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace,
      LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END,c.relowner))) a
      WHERE n.nspname='recon' AND c.relkind IN ('r','p','S')
        AND (a.grantee=(SELECT oid FROM pg_roles WHERE rolname=$1) OR c.relowner=(SELECT oid FROM pg_roles WHERE rolname=$1))) AS count`,
  [appRole]);
  if (direct.rows[0].count !== 0) throw new Error("迁移前应用角色有未审核直接权限");
}

export async function runMigrations({ only } = {}) {
  const expectedRole = requiredRole("V3_TEST_MIGRATION_ROLE");
  const manifest = await loadManifest();
  if (only && !manifest.some((x) => x.version === only)) throw new Error("未知单次迁移");
  const { client, role } = await connectVerified("V3_TEST_MIGRATION_DATABASE_URL");
  let locked = false;
  try {
    if (role !== expectedRole) throw new Error("迁移角色不匹配");
    await client.query("SELECT pg_advisory_lock(hashtext('v3_test_schema_migrations'))");
    locked = true;
    await assertPreparedRoles(client, expectedRole);
    for (const entry of manifest) {
      const hasHistory = (await client.query("SELECT to_regclass('recon.schema_migrations') IS NOT NULL AS present")).rows[0].present;
      const hasChecksum = (await client.query("SELECT to_regclass('recon.migration_checksums') IS NOT NULL AS present")).rows[0].present;
      if (hasHistory !== hasChecksum) throw new Error("历史表与校验和表状态不一致；旧环境需单独审计接纳");
      const recorded = hasHistory && (await client.query("SELECT 1 FROM recon.schema_migrations WHERE version=$1", [entry.version])).rowCount === 1;
      if (recorded) {
        await assertRecordedMigration(client, entry);
        if (only === entry.version) return { version: entry.version, status: "SKIPPED_VERIFIED" };
        continue;
      }
      if (only && only !== entry.version) throw new Error("目标迁移的前置版本未完整执行，拒绝自动补跑");
      const state = await objectState(client, entry.version);
      if (state.some(Boolean)) throw new Error("迁移记录缺失但目标对象已存在；拒绝重放");
      await client.query("BEGIN");
      try {
        if (entry.version.startsWith("004_")) {
          await client.query("LOCK TABLE recon.reconciliations IN ACCESS EXCLUSIVE MODE");
          const populated = await client.query("SELECT EXISTS (SELECT 1 FROM recon.reconciliations LIMIT 1) AS present");
          if (populated.rows[0].present) throw new Error("004 旧数据回填需独立审计；测试执行器只允许空业务表");
        }
        if (entry.version.startsWith("008_")) {
          await client.query(`LOCK TABLE ${businessTables.map((table) => `recon.${table}`).join(", ")}
            IN ACCESS EXCLUSIVE MODE`);
          await assert008FirstInitialization(client);
        }
        await client.query(entry.sql);
        if (entry.version.startsWith("001_")) {
          await client.query(`CREATE TABLE recon.migration_checksums (
            version text PRIMARY KEY REFERENCES recon.schema_migrations(version),
            sha256 char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
        }
        const version = await client.query("SELECT 1 FROM recon.schema_migrations WHERE version=$1", [entry.version]);
        if (version.rowCount !== 1) throw new Error("迁移没有写入版本记录");
        await client.query("INSERT INTO recon.migration_checksums(version,sha256) VALUES($1,$2)", [entry.version, entry.sha256]);
        const after = await objectState(client, entry.version);
        if (after.some((present) => !present)) throw new Error("迁移执行后目标 DDL 不完整");
        if (entry.version.startsWith("012_")) await assertPermissionMatrix(client);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      }
      if (only) return { version: entry.version, status: "APPLIED" };
    }
    return { status: "COMPLETE" };
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(hashtext('v3_test_schema_migrations'))").catch(() => {});
    await client.end().catch(() => {});
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.length !== 3 || process.argv[2] !== "--approved-apply")
    throw new Error("需要显式 --approved-apply；不得未经审核执行迁移");
  try { console.log(JSON.stringify(await runMigrations())); }
  catch (error) { console.error(safeFailure(error)); process.exitCode = 1; }
}
