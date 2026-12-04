// Read-only, real PostgreSQL contract check for the dedicated V3 test database.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { connectVerified } from "../scripts/v3-test-db-target.mjs";

const migrationUrl = process.env.V3_TEST_MIGRATION_DATABASE_URL;
const appUrl = process.env.V3_TEST_APP_DATABASE_URL;
const blocked = !migrationUrl || !appUrl;
const matrix = JSON.parse(await readFile(new URL("../infra/postgres/v3-test/permission-matrix.json", import.meta.url), "utf8"));
const approved = JSON.parse(await readFile(new URL("../infra/postgres/v3-test/approved-migrations.json", import.meta.url), "utf8"));

async function inspect(name, callback) {
  const { client } = await connectVerified(name);
  try {
    await client.query("BEGIN READ ONLY");
    await callback(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
}

test("dedicated PostgreSQL 16 schema has the ordered V3 migrations and 15 account seeds",
  { skip: blocked && "BLOCKED_DB_ISOLATION: dedicated test credentials and tunnel are not configured" },
  async () => {
    await inspect("V3_TEST_MIGRATION_DATABASE_URL", async (client) => {
      const expected = ["001_foundation", "004_reconciliation_owner_name", "005_spd_dashboard_dataset",
        "006_ledger_verification_runtime", "007_remaining_business_imports", "008_manual_resolution_status",
        "010_independent_account_authorization", "011_account_write_safety",
        "012_v3_permissions_trigger_candidate"];
      const actual = (await client.query("SELECT version FROM recon.schema_migrations ORDER BY applied_at, version"))
        .rows.map((row) => row.version);
      const positions = expected.map((version) => actual.indexOf(version));
      assert.ok(positions.every((position) => position >= 0), "required migration missing");
      assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
      const accounts = await client.query("SELECT account_id,account_type,region_name,session_limit FROM recon.auth_accounts");
      assert.equal(accounts.rowCount, 15);
      assert.equal(accounts.rows.filter((row) => row.account_type === "REGION_ACCOUNT").length, 14);
      assert.equal(accounts.rows.filter((row) => row.account_type === "ADMIN_ACCOUNT" && row.account_id === "ADMIN" && row.region_name === null).length, 1);
      assert.ok(accounts.rows.every((row) => row.session_limit >= 5 && row.session_limit <= 7));
      const checksums = (await client.query("SELECT version,sha256 FROM recon.migration_checksums ORDER BY version")).rows;
      assert.deepEqual(checksums, [...approved].sort((a,b) => a.version.localeCompare(b.version)));
      const columns = (await client.query(`SELECT table_name,column_name FROM information_schema.columns
        WHERE table_schema='recon' AND table_name IN ('difference_items','followup_items','material_status','spd_dashboard_rows','auth_sessions','auth_audit_logs')`)).rows;
      const has = (table, column) => columns.some((row) => row.table_name === table && row.column_name === column);
      for (const table of ["difference_items", "followup_items", "material_status"]) {
        for (const column of ["created_by_account_id", "data_source", "deleted_at", "deleted_by_account_id", "deleted_reason"])
          assert.ok(has(table, column), `${table}.${column} missing`);
      }
      for (const column of ["account_id", "token_hash", "expires_at", "revoked_at"])
        assert.ok(has("auth_sessions", column), `auth_sessions.${column} missing`);
      assert.ok(has("auth_audit_logs", "actor_account_id"));
      assert.ok(has("spd_dashboard_rows", "deleted_at"));
    });
  });

test("dedicated app role matches every table, column and sequence grant",
  { skip: blocked && "BLOCKED_DB_ISOLATION: dedicated test credentials and tunnel are not configured" },
  async () => {
    let migrationUser;
    await inspect("V3_TEST_MIGRATION_DATABASE_URL", async (client) => {
      migrationUser = (await client.query("SELECT current_user AS role")).rows[0].role;
    });
    await inspect("V3_TEST_APP_DATABASE_URL", async (client) => {
      assert.notEqual((await client.query("SELECT current_user AS role")).rows[0].role, migrationUser);
      const objects = (await client.query(`SELECT c.relname,c.relkind,owner.rolname AS owner,c.relrowsecurity,
        c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_roles owner ON owner.oid=c.relowner WHERE n.nspname='recon' AND c.relkind IN ('r','p','S')`)).rows;
      assert.deepEqual(objects.filter(x => x.relkind !== "S").map(x => x.relname).sort(), Object.keys(matrix.tables).sort());
      assert.deepEqual(objects.filter(x => x.relkind === "S").map(x => x.relname).sort(), Object.keys(matrix.sequences).sort());
      const appRole = (await client.query("SELECT current_user AS role")).rows[0].role;
      assert.ok(objects.every(x => x.owner !== appRole), "application role must not own any recon object");
      assert.ok((await client.query("SELECT has_schema_privilege(current_user,'recon','USAGE') AS ok")).rows[0].ok);
      assert.equal((await client.query("SELECT has_schema_privilege(current_user,'recon','CREATE') AS ok")).rows[0].ok, false);
      for (const [table, expected] of Object.entries(matrix.tables)) {
        const object = `recon.${table}`;
        for (const [letter, privilege] of [["S","SELECT"],["I","INSERT"],["U","UPDATE"],["D","DELETE"]]) {
          const allowed = (await client.query("SELECT has_table_privilege(current_user,$1,$2) AS ok", [object, privilege])).rows[0].ok;
          assert.equal(allowed, expected.grant.includes(letter), `${table} ${privilege}`);
        }
        for (const column of expected.update ?? []) {
          const allowed = (await client.query("SELECT has_column_privilege(current_user,$1,$2,'UPDATE') AS ok", [object,column])).rows[0].ok;
          assert.equal(allowed, true, `${table}.${column} UPDATE`);
        }
        const protectedColumn = (await client.query(`SELECT column_name FROM information_schema.columns
          WHERE table_schema='recon' AND table_name=$1 AND column_name IN
          ('created_by_account_id','data_source','token_hash','actor_account_id','before_data')
          ORDER BY column_name LIMIT 1`, [table])).rows[0]?.column_name;
        if (protectedColumn) {
          const allowed = (await client.query("SELECT has_column_privilege(current_user,$1,$2,'UPDATE') AS ok", [object,protectedColumn])).rows[0].ok;
          assert.equal(allowed, false, `${table}.${protectedColumn} protected UPDATE`);
        }
      }
      for (const [sequence, expected] of Object.entries(matrix.sequences))
        for (const privilege of ["USAGE","SELECT","UPDATE"])
          assert.equal((await client.query("SELECT has_sequence_privilege(current_user,$1,$2) AS ok",
          [`recon.${sequence}`,privilege])).rows[0].ok, expected[privilege.toLowerCase()], `${sequence} ${privilege}`);
      const bypass = await client.query("SELECT rolbypassrls,rolsuper,rolcreatedb,rolcreaterole,rolreplication FROM pg_roles WHERE rolname=current_user");
      assert.ok(Object.values(bypass.rows[0]).every(x => x === false));
      const inheritance = await client.query(`SELECT pg_has_role(current_user,'quarterly_app','USAGE') AS inherited,
        pg_has_role(current_user,'quarterly_app','SET') AS can_set`);
      assert.equal(inheritance.rows[0].inherited, true);
      assert.equal(inheritance.rows[0].can_set, false);
      const publicGrants = await client.query(`SELECT count(*)::int AS count FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace,
        LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END,c.relowner))) a
        WHERE n.nspname='recon' AND c.relkind IN ('r','p','S') AND a.grantee=0`);
      assert.equal(publicGrants.rows[0].count, 0);
      const defaults = await client.query(`SELECT count(*)::int AS count FROM pg_default_acl d,
        LATERAL aclexplode(d.defaclacl) a WHERE d.defaclobjtype IN ('r','S') AND a.grantee=0`);
      assert.equal(defaults.rows[0].count, 0);
      const rls = objects.filter(x => x.relrowsecurity);
      if (rls.length) {
        const policies = await client.query("SELECT tablename,count(*)::int AS count FROM pg_policies WHERE schemaname='recon' GROUP BY tablename");
        for (const table of rls) assert.ok(policies.rows.some(x => x.tablename === table.relname && x.count > 0), `${table.relname} RLS without policy`);
      }
    });
  });

test("real app role can issue normal save columns but cannot edit ownership or audit fields",
  { skip: (blocked || process.env.V3_TEST_DB_WRITE_PROBE !== "approved") &&
    "BLOCKED_DB_ISOLATION: approved dedicated write probe is not configured" },
  async () => {
    const { client } = await connectVerified("V3_TEST_APP_DATABASE_URL");
    try {
      await client.query("BEGIN");
      await client.query("UPDATE recon.reconciliations SET customer_book_amount=customer_book_amount WHERE false");
      await client.query("SAVEPOINT protected_update");
      await assert.rejects(client.query("UPDATE recon.difference_items SET created_by_account_id='forged' WHERE false"),
        (error) => error.code === "42501");
      await client.query("ROLLBACK TO SAVEPOINT protected_update");
      await client.query("SAVEPOINT audit_update");
      await assert.rejects(client.query("UPDATE recon.audit_logs SET action='forged' WHERE false"),
        (error) => error.code === "42501");
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }
  });
