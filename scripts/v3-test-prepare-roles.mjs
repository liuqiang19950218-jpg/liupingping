// Candidate only. Execute after Hermes approval with the initialization manager URL.
import { connectVerified, quoteRole, requiredRole, safeFailure } from "./v3-test-db-target.mjs";

const appRole = requiredRole("V3_TEST_APP_ROLE");
const migrationRole = requiredRole("V3_TEST_MIGRATION_ROLE");
const bootstrapRole = requiredRole("V3_TEST_BOOTSTRAP_ROLE");
if (new Set([appRole, migrationRole, bootstrapRole, "quarterly_app"]).size !== 4)
  throw new Error("角色必须彼此独立");

let client;
let transaction = false;
try {
  const connected = await connectVerified("V3_TEST_BOOTSTRAP_DATABASE_URL");
  client = connected.client;
  if (connected.role !== bootstrapRole) throw new Error("实际初始化管理角色不匹配");
  const roles = (await client.query(
    "SELECT rolname,rolcanlogin,rolinherit,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=ANY($1::text[])",
    [[appRole, migrationRole, bootstrapRole, "quarterly_app"]],
  )).rows;
  const byName = new Map(roles.map((row) => [row.rolname, row]));
  const app = byName.get(appRole);
  const migration = byName.get(migrationRole);
  const bootstrap = byName.get(bootstrapRole);
  if (!app?.rolcanlogin || !app?.rolinherit || !migration?.rolcanlogin || !bootstrap?.rolcanlogin ||
      !bootstrap.rolcreaterole && !bootstrap.rolsuper ||
      [app, migration].some((role) => role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolreplication || role.rolbypassrls)) {
    throw new Error("角色属性不符合独立测试库权限矩阵");
  }
  const group = byName.get("quarterly_app");
  if (group && (group.rolcanlogin || group.rolsuper || group.rolcreatedb || group.rolcreaterole || group.rolreplication || group.rolbypassrls))
    throw new Error("既有 quarterly_app 权限组属性不安全");

  const memberships = (await client.query(`SELECT grp.rolname AS group_name, member.rolname AS member_name,
    m.inherit_option,m.set_option,m.admin_option FROM pg_auth_members m
    JOIN pg_roles grp ON grp.oid=m.roleid JOIN pg_roles member ON member.oid=m.member
    WHERE grp.rolname='quarterly_app' OR member.rolname=ANY($1::text[])`,
  [[appRole, migrationRole, "quarterly_app"]])).rows;
  if (memberships.some((m) => m.group_name !== "quarterly_app" || m.member_name !== appRole ||
      !m.inherit_option || m.set_option || m.admin_option) || memberships.length > 1)
    throw new Error("已有角色成员关系超出已审核范围");
  if (group && memberships.length !== 1)
    throw new Error("既有权限组缺少受控成员关系；拒绝盲目变更");

  const publicGrants = await client.query(`SELECT
    (SELECT count(*)::int FROM pg_database d, LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
      WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='CREATE') +
    (SELECT count(*)::int FROM pg_namespace n, LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
      WHERE n.nspname='recon' AND a.grantee=0 AND a.privilege_type IN ('USAGE','CREATE')) +
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace,
      LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END,c.relowner))) a
      WHERE n.nspname='recon' AND c.relkind IN ('r','p','S') AND a.grantee=0) AS count`);
  if (publicGrants.rows[0].count !== 0) throw new Error("PUBLIC 拥有测试业务对象或建库权限");
  const unsafeDefaults = await client.query(`SELECT count(*)::int AS count FROM pg_default_acl d,
    LATERAL aclexplode(d.defaclacl) a WHERE d.defaclobjtype IN ('r','S')
      AND (a.grantee=0 OR a.grantee IN
        (SELECT oid FROM pg_roles WHERE rolname=ANY($1::text[])))`,
  [[appRole, "quarterly_app"]]);
  if (unsafeDefaults.rows[0].count !== 0) throw new Error("PUBLIC 或应用角色默认表/序列权限不安全");
  const directApp = await client.query(`SELECT
    (SELECT count(*)::int FROM pg_namespace n, LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
      WHERE n.nspname='recon' AND a.grantee=(SELECT oid FROM pg_roles WHERE rolname=$1)) +
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace,
      LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END,c.relowner))) a
      WHERE n.nspname='recon' AND c.relkind IN ('r','p','S')
        AND (a.grantee=(SELECT oid FROM pg_roles WHERE rolname=$1) OR c.relowner=(SELECT oid FROM pg_roles WHERE rolname=$1))) AS count`,
  [appRole]);
  if (directApp.rows[0].count !== 0) throw new Error("应用登录角色存在未审核直接授权或对象所有权");
  if (group) {
    const unsafeGroup = await client.query(`SELECT
      (SELECT count(*)::int FROM pg_database d, LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
        WHERE d.datname=current_database() AND a.grantee=(SELECT oid FROM pg_roles WHERE rolname='quarterly_app')
          AND a.privilege_type='CREATE') +
      (SELECT count(*)::int FROM pg_namespace n, LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
        WHERE n.nspname='recon' AND a.grantee=(SELECT oid FROM pg_roles WHERE rolname='quarterly_app')
          AND a.privilege_type='CREATE') +
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace,
        LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END,c.relowner))) a
        WHERE n.nspname='recon' AND a.grantee=(SELECT oid FROM pg_roles WHERE rolname='quarterly_app')
          AND a.privilege_type IN ('DELETE','TRUNCATE','REFERENCES','TRIGGER')) AS count`);
    if (unsafeGroup.rows[0].count !== 0) throw new Error("既有权限组拥有未审核管理或物理删除权限");
  }

  await client.query("BEGIN");
  transaction = true;
  await client.query("SELECT pg_advisory_xact_lock(hashtext('v3_test_role_prepare'))");
  if (!group) await client.query("CREATE ROLE quarterly_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS");
  if (!group) {
    await client.query(`GRANT quarterly_app TO ${quoteRole(appRole)} WITH INHERIT TRUE`);
    await client.query(`GRANT quarterly_app TO ${quoteRole(appRole)} WITH SET FALSE`);
  }
  const membership = await client.query(`SELECT m.inherit_option,m.set_option,m.admin_option
    FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.roleid JOIN pg_roles a ON a.oid=m.member
    WHERE g.rolname='quarterly_app' AND a.rolname=$1`, [appRole]);
  if (membership.rowCount !== 1 || !membership.rows[0].inherit_option ||
      membership.rows[0].set_option || membership.rows[0].admin_option)
    throw new Error("应用角色成员关系校验失败");
  await client.query("COMMIT");
  transaction = false;
  console.log("专用测试数据库权限组及成员关系已准备；未处理密码或业务数据。");
} catch (error) {
  if (transaction) await client?.query("ROLLBACK").catch(() => {});
  console.error(safeFailure(error));
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => {});
}
