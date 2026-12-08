// Read-only pre-migration gate for the known empty dedicated V3 test database.
import { connectVerified, requiredRole, safeFailure } from "./v3-test-db-target.mjs";

let client;
try {
  const migrationRole = requiredRole("V3_TEST_MIGRATION_ROLE");
  const appRole = requiredRole("V3_TEST_APP_ROLE");
  const connected = await connectVerified("V3_TEST_MIGRATION_DATABASE_URL");
  client = connected.client;
  if (connected.role !== migrationRole || migrationRole === appRole)
    throw new Error("迁移连接角色不匹配或未与应用角色分离");
  await client.query("BEGIN READ ONLY");
  const roles = (await client.query(
    "SELECT rolname,rolcanlogin,rolinherit,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=ANY($1::text[])",
    [[migrationRole, appRole, "quarterly_app"]],
  )).rows;
  const byName = new Map(roles.map((row) => [row.rolname, row]));
  const migration = byName.get(migrationRole);
  const app = byName.get(appRole);
  const group = byName.get("quarterly_app");
  if (!migration?.rolcanlogin || !app?.rolcanlogin || !app?.rolinherit || !group || group.rolcanlogin ||
      [migration, app, group].some((role) => role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolreplication || role.rolbypassrls))
    throw new Error("角色属性与权限矩阵不符");
  const databaseCreate = await client.query("SELECT has_database_privilege(current_user,current_database(),'CREATE') AS allowed");
  if (!databaseCreate.rows[0]?.allowed) throw new Error("迁移角色缺少创建测试库 schema 的权限");
  const member = await client.query(`SELECT m.inherit_option,m.set_option,m.admin_option FROM pg_auth_members m
    JOIN pg_roles g ON g.oid=m.roleid JOIN pg_roles a ON a.oid=m.member
    WHERE g.rolname='quarterly_app' AND a.rolname=$1`, [appRole]);
  if (member.rowCount !== 1 || !member.rows[0].inherit_option ||
      member.rows[0].set_option || member.rows[0].admin_option)
    throw new Error("应用角色未安全继承权限组");
  const unexpected = await client.query(`SELECT count(*)::int AS count FROM pg_auth_members m
    JOIN pg_roles g ON g.oid=m.roleid JOIN pg_roles a ON a.oid=m.member
    WHERE (g.rolname='quarterly_app' OR a.rolname=ANY($1::text[]))
      AND NOT (g.rolname='quarterly_app' AND a.rolname=$2
        AND m.inherit_option AND NOT m.set_option AND NOT m.admin_option)`,
  [[appRole, migrationRole, "quarterly_app"], appRole]);
  if (unexpected.rows[0].count !== 0) throw new Error("存在额外角色成员关系");
  const publicGrants = await client.query(`SELECT
    (SELECT count(*)::int FROM pg_database d, LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
      WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='CREATE') +
    (SELECT count(*)::int FROM pg_namespace n, LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
      WHERE n.nspname='recon' AND a.grantee=0 AND a.privilege_type IN ('USAGE','CREATE')) +
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace,
      LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END,c.relowner))) a
      WHERE n.nspname='recon' AND c.relkind IN ('r','p','S') AND a.grantee=0) AS count`);
  if (publicGrants.rows[0].count !== 0) throw new Error("PUBLIC 拥有测试业务对象或建库权限");
  const objects = await client.query(`SELECT count(*)::int AS count FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='recon'
    AND c.relname <> 'schema_migrations' AND c.relkind IN ('r','p','S')`);
  const triggers = await client.query(`SELECT count(*)::int AS count FROM pg_trigger t
    JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='recon' AND NOT t.tgisinternal`);
  const migrationTable = await client.query("SELECT to_regclass('recon.schema_migrations') IS NOT NULL AS exists");
  let versions = 0;
  if (migrationTable.rows[0].exists)
    versions = Number((await client.query("SELECT count(*)::int AS count FROM recon.schema_migrations")).rows[0].count);
  if (Number(objects.rows[0].count) !== 0 || Number(triggers.rows[0].count) !== 0 || versions !== 0)
    throw new Error("数据库不是已确认的空库；停止首次迁移方案");
  await client.query("ROLLBACK");
  console.log("只读前置检查通过：目标库、角色分离、权限组继承及空库状态符合预期。");
} catch (error) {
  await client?.query("ROLLBACK").catch(() => {});
  console.error(safeFailure(error));
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => {});
}
