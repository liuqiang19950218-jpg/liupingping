// 008 can only be applied by the reviewed, checksum-aware migration runner.
// The runner verifies predecessor history, DDL, absence of business data,
// transaction rollback, and the dedicated test instance identity.
import { runMigrations } from "./v3-test-migration-runner.mjs";
import { safeFailure } from "./v3-test-db-target.mjs";

if (process.argv.length !== 3 || process.argv[2] !== "--approved-apply")
  throw new Error("需要显式 --approved-apply；本脚本不能用于未经审核的迁移");

try {
  console.log(JSON.stringify(await runMigrations({ only: "008_manual_resolution_status" })));
} catch (error) {
  console.error(safeFailure(error));
  process.exitCode = 1;
}
