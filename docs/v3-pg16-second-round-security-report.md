# V3 PostgreSQL 16 第二轮迁移安全整改（候选，未执行）

目标仅为 `quarterly_recon_v3_test`。本轮没有连接业务数据库、执行迁移、初始化账号或部署。原始 001、004、005、006、007、008、010、011 SQL 保持原字节；012 仍为测试专用后续兼容迁移候选，不得直接用于正式库。`approved-migrations.json` 只是原始字节哈希白名单，不代表 Hermes 已批准执行。

## 完整对象权限矩阵

机器可核验的逐对象、逐列矩阵在 `infra/postgres/v3-test/permission-matrix.json`；共 28 张表（含由候选执行器创建的 `migration_checksums`）和 3 个序列。字母 S/I 分别为 SELECT/INSERT；所有表均无表级 UPDATE、DELETE、TRUNCATE、REFERENCES、TRIGGER 授权；仅下列指定列可 UPDATE。管理员、区域账号的业务范围继续由服务端 AuthContext/Guard 判定，这个数据库角色是共享应用登录角色。

| 类别 | 对象 | S/I | 可 UPDATE 的列 |
| --- | --- | --- | --- |
| 迁移元数据 | schema_migrations, migration_checksums | 无 | 无 |
| 旧身份 | users, roles, user_roles | 无 | 无 |
| 基础业务 | quarters, regions, account_sets, customers | S/I | 无 |
| 导入批次 | import_batches | S/I | status, inserted_count, updated_count, skipped_count |
| 对账 | reconciliations | S/I | company_receivable, customer_book_amount, reconciliation_difference, reconciliation_status, solution_date, solution, bad_debt_amount, bad_debt_reason, adjustment_amount, adjustment_reason, financial_attention, process_stage, owner_name, manual_resolution_status, updated_at, version |
| 账簿旧表 | ledger_invoices | S | 无 |
| 差额 | difference_items | S/I | category, invoice_no, invoice_date, difference_amount, difference_description, attachment_keys, verification_status, updated_at, version, deleted_at, deleted_by_account_id, deleted_reason |
| 跟进 | followup_items | S/I | follow_status, risk_level, process_stage, expected_complete_at, next_follow_up_at, latest_follow_up_at, closed_at, updated_at, version, deleted_at, deleted_by_account_id, deleted_reason |
| 跟进事件 | followup_events | S/I | 无 |
| 资料 | material_status | S/I | provided, raw_value, source_batch_id, updated_at, deleted_at, deleted_by_account_id, deleted_reason |
| 旧附件 | file_objects | 无 | 无 |
| 审计 | audit_logs | I | 无 |
| 历史迁移 | legacy_snapshots | 无 | 无 |
| 业务迁移审计 | migration_manifests | S/I | 无 |
| SPD | spd_dashboard_rows | S/I | deleted_at, deleted_by_account_id, deleted_reason |
| 账簿数据集 | ledger_datasets | S/I | is_active |
| 账簿核验条目 | ledger_verification_entries | S/I | 无 |
| 认证账号 | auth_accounts | S | password_hash, password_changed_at, active, session_limit, updated_at |
| 会话 | auth_sessions | S/I | revoked_at, revoked_reason |
| 登录尝试 | auth_login_attempts | S/I | 无 |
| 认证审计 | auth_audit_logs | I | 无 |
| 附件 | account_attachments | S/I | deleted_at, deleted_by_account_id, deleted_reason |

序列 `audit_logs_id_seq`、`auth_login_attempts_id_seq`、`auth_audit_logs_id_seq`：仅 USAGE；SELECT 和 UPDATE 均拒绝。当前服务端插入 BIGSERIAL 时使用 `nextval`，没有调用 `currval`、`lastval` 或 `setval`。012 撤销旧 005–008 的表级 UPDATE/DELETE 后逐对象授权；PUBLIC 不得访问业务表及序列。迁移执行角色仍拥有其创建的对象，应用角色不得成为对象所有者，也不得有 BYPASSRLS。当前指定迁移没有启用 RLS；区域编辑隔离保留在同一后端 Guard，不通过分库或改变跨区域客户级读取规则实现。

## 008 一次性执行与失败回滚

`scripts/v3-test-apply-008-once.mjs` 只调用有版本/哈希/DDL 核验的执行器。008 未记录时，执行器要求所有前置迁移有匹配校验和、`reconciliations` 的 `source_payload`/`owner_name` 存在、目标列和检查约束均不存在，并在事务内独占锁定相关业务表后确认它们全部为空。任何已有人工业务数据或部分 DDL 均拒绝执行。版本已记录但校验和或 DDL 不一致也拒绝跳过。原 008 的事务外壳由执行器移除，SQL、版本记录、校验和写入及后置 DDL 检查在同一事务内；异常 ROLLBACK，不留下完成记录。不能通过删除迁移记录强行重跑。对已包含业务数据但缺少版本记录的旧环境，本方案要求人工独立审计，**不能自动接纳**。

## 迁移执行器与历史兼容

`scripts/v3-test-migration-runner.mjs` 固定顺序为 001、004、005、006、007、008、010、011、012。每个文件必须与 `approved-migrations.json` 的 SHA-256 完全一致。`recon.migration_checksums` 在 001 事务内创建，随后每次迁移原子地写入版本和哈希；已执行且哈希/目标结构一致时跳过，不一致时停止。迁移记录缺失但对象已存在时停止。会话级 advisory lock 序列化执行器；008 另有业务表锁。011 只能由此执行器首次执行，已执行版本不能直接重放；012 在 011 后修复附件触发器并补足权限。旧环境若已有 `schema_migrations` 而没有 `migration_checksums`，执行器拒绝自动补录；Hermes 必须先对原 SQL、对象状态及历史记录做独立接纳设计，不能修改历史 SQL 来掩盖差异。

执行器在任何迁移 SQL 前核验角色属性、成员关系、PUBLIC/默认/直接应用授权与测试库 CREATE 权限。004 同样包含历史回填，因此缺失版本时仅允许空 `reconciliations` 表；有历史业务数据的旧环境必须走独立接纳流程。

## 实例身份与角色边界

测试目标静态配置为 `infra/postgres/v3-test/instance-identity.json`，使用 Hermes 只读核验的容器 ID、名称、网络、Volume、绑定地址/端口及 PostgreSQL system_identifier。连接前后使用现有 SSH Host 只读 `docker inspect` 比对容器；连接后比对数据库名、服务器端口、PostgreSQL 主版本、system_identifier 和实际角色。恢复、克隆或重建使任何一个身份变化时默认拒绝，并由 Hermes 重新审计配置；地址和库名单独匹配不足以放行。生产库与现有 staging 不在允许 URL 白名单内。`pg_control_system()` 可能需要额外的狭窄函数 EXECUTE 权限；不得为此给应用/迁移角色 `pg_monitor`、超级用户或 BYPASSRLS。若角色无法读取此值，连接检查应失败关闭，由 Hermes 审核最小权限方案。

`quarterly_app` 为 NOLOGIN 权限组，实际应用 LOGIN 角色只继承它且不能 SET ROLE。应用/迁移角色禁止 SUPERUSER、CREATEDB、CREATEROLE、REPLICATION、BYPASSRLS；应用角色还需 INHERIT。迁移角色拥有测试库迁移所需 CREATE，不用于业务请求；初始化管理角色只执行经审批的角色准备。准备脚本检查已有成员关系、PUBLIC 建库/业务对象/默认授权及权限组危险权限，发现未知状态拒绝修改；不会盲目重置已存在角色。实际角色名由环境显式提供，脚本无密码或 Token。

## 额外空库兼容缺口

V3 两条季度基础导入路径写入 `reconciliations.source_row_key`，指定原始迁移未创建该列。012 候选新增可空列，保留旧数据。011 将 SPD 唯一索引改成 `WHERE deleted_at IS NULL` 的部分索引，因此 `lib/server/recon/spd-import.ts` 的冲突目标同步加同一谓词，避免正常 SPD 导入因不能推断唯一索引而失败。这两项均需真实 PostgreSQL 验证。

## 测试与阻塞

离线测试覆盖 URL/角色拒绝、容器克隆拒绝、迁移哈希、008 有数据/部分 DDL 拒绝。`tests/v3-postgres-schema.integration.test.mjs` 准备了真实 PostgreSQL 版本/哈希/对象完整性、逐表/列/序列权限、PUBLIC、成员继承、所有者及 RLS 盘点；另有需显式批准的回滚式正常 UPDATE/受保护字段拒绝探针。`tests/v3-postgres-migration-safety.integration.test.mjs` 准备了 008/011 重复调用跳过、附件触发器数量、迁移锁竞争及事务失败回滚探针。没有独立测试库凭据、已审定的 `pg_control_system()` 读取权限和执行迁移授权，这些真实 PostgreSQL 探针仍为 `BLOCKED_DB_ISOLATION`。没有任何真实数据库 PASS 声明。

下一步 Hermes 需独立复核 SQL/角色/实例身份，并批准或修订测试库迁移方案；批准前整体仍为 FAIL，不得执行任何 V3 迁移或账号初始化。

## 2026-11-11 本机验证记录

| 命令/检查 | 实际结果 |
| --- | --- |
| `node --check`（本轮迁移/角色/目标脚本和集成测试） | 退出码 0 |
| `node --test tests/v3-test-db-migration-prep.test.mjs tests/v3-postgres-schema.integration.test.mjs tests/v3-postgres-migration-safety.integration.test.mjs` | 退出码 0；7 PASS，6 SKIP（真实 DB） |
| `npm test` | 退出码 0；vinext build 完成，仓库默认 4 项测试 PASS |
| `npm run lint` | 退出码 0；0 error，70 warning |
| `npx tsc --noEmit --pretty false` | 退出码 1；58 项错误，整仓类型检查未通过 |
| 现有 SSH Host 的 `docker inspect` 容器身份比对 | 只读 PASS；没有连接数据库 |
| `git diff --check` | 退出码 1；原有 `worker/index.ts:33-36` 行尾空格；本轮 `lib/server/recon/spd-import.ts` 的定向 diff 检查退出码 0。本轮未修改 Worker。 |
| 真实 PostgreSQL 16 SQL 执行、权限、触发器、重复迁移、并发锁、失败回滚 | `BLOCKED_DB_ISOLATION`；本机无测试库凭据，且迁移未获批准 |

工作区：`codex/account-permission-v3`，HEAD `3fc381bf682305f03b4263b1aaace0c7c135106d`。本轮结束时 58 项跟踪变更、52 个未跟踪文件、暂存 0；原先 58/46 的路径均保留，新增 6 个文件。`app/chatgpt-auth.ts` 仍为删除状态。Git index SHA-256 仍为 `7CF4863BEC8B09542011020AC55C79FB996072E590C5D66144C9112DD43B35FE`。没有 commit、push、merge 或部署。

## 本轮文件变更清单

- 新增：`infra/postgres/v3-test/instance-identity.json`、`infra/postgres/v3-test/approved-migrations.json`、`infra/postgres/v3-test/permission-matrix.json`、`scripts/v3-test-migration-runner.mjs`、`tests/v3-postgres-migration-safety.integration.test.mjs`、`docs/v3-pg16-second-round-security-report.md`。
- 修改原有未跟踪文件：`infra/postgres/v3-test/012_v3_permissions_trigger_candidate.sql`、`infra/postgres/v3-test/post-migration-permissions.sql`、`scripts/v3-test-db-target.mjs`、`scripts/v3-test-prepare-roles.mjs`、`scripts/v3-test-db-preflight.mjs`、`scripts/v3-test-apply-008-once.mjs`、`tests/v3-test-db-migration-prep.test.mjs`、`tests/v3-postgres-schema.integration.test.mjs`、`docs/v3-pg16-migration-rollback-plan.md`。
- 修改原有跟踪变更文件：`lib/server/recon/spd-import.ts`，仅为匹配 011 的部分唯一索引更新 SPD 导入冲突目标谓词。
