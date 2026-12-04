# V3 PostgreSQL 16 迁移兼容性整改候选（2026-11-11）

**状态：仅离线准备，未连接或修改任何数据库。** 工作区分支 `codex/account-permission-v3`，HEAD `3fc381bf682305f03b4263b1aaace0c7c135106d`。Hermes 报告专用测试库为空；本轮没有独立复查数据库实例。仓库中 `db/postgres.ts` 以 `DATABASE_URL` 建立日常应用连接，但当前 Windows 环境未配置连接变量；配置文件未暴露实际应用、迁移及初始化管理角色名。因此脚本要求由授权方显式提供并核对真实角色名，不能据 `quarterly_app` 推断实际登录名。

## A/B. 角色方案与权限矩阵

`quarterly_app` 作为 **NOLOGIN 权限组**；真实应用 LOGIN 角色以 PostgreSQL 16 的 `INHERIT TRUE` 成员关系取得权限，`SET FALSE`、`ADMIN FALSE`，不拥有业务对象。初始化管理账号仅负责建立权限组和成员关系；迁移账号创建 schema、表、索引、序列及执行经批准的迁移；日常应用不使用这两个账号。准备脚本：`scripts/v3-test-prepare-roles.mjs`。PostgreSQL 16 的角色成员选项见官方 [GRANT 文档](https://www.postgresql.org/docs/16/sql-grant.html)。

| 角色 | LOGIN | 超级用户/CREATEDB/CREATEROLE/BYPASSRLS | 预期权限 |
|---|---|---|---|
| 初始化管理账号（实际名称待核） | 是 | 必须具备受控角色管理能力；脚本不赋予新权限 | 在专用测试集群一次性建立 `quarterly_app` 并授予真实应用账号成员关系；不供业务连接。 |
| 迁移账号（实际名称待核） | 是 | 四项均不得有 | 对专用测试数据库有 CREATE，可创建并拥有 `recon` schema/迁移对象，执行经审核的 SQL；不作为应用账号。 |
| `quarterly_app` | 否 | 四项均不得有 | `recon` schema USAGE，逐表/逐列业务权限和两个审计序列 USAGE；无数据库 CREATE、角色管理或广域 ALL 授权。 |
| 实际应用账号（实际名称待核） | 是 | 四项均不得有 | 继承 `quarterly_app`，无 `SET ROLE quarterly_app`、无成员管理权；生产代码从 `DATABASE_URL` 取得连接。 |

旧 `005–007` 对 SPD/账簿表授予 DELETE，而当前 `app/lib/services` 运行时代码未发现这些表的物理 DELETE。候选 012 显式撤销该组角色的 DELETE；正式执行前仍须复核维护脚本与实际角色授权。旧 `scripts/formal/replace_2026_q2_base_reconciliation.py` 含物理 DELETE，不能用应用角色运行，也不是本轮测试迁移工具。

## C. 010 最小权限矩阵

原 010 对以下对象没有显式应用授权；若迁移账号与应用账号分离且无额外默认授权，应用登录及审计写入会失败。候选 SQL：`infra/postgres/v3-test/012_v3_permissions_trigger_candidate.sql`，仅限测试库。

| 010/011 对象 | 当前迁移显式应用授权 | 应用运行所需最小权限 |
|---|---|---|
| `recon.auth_accounts` | 无 | SELECT；仅 `password_hash,password_changed_at,active,session_limit,updated_at` 列 UPDATE。无 INSERT、DELETE、账号类型/区域修改。 |
| `recon.auth_sessions` | 无 | SELECT、INSERT；仅 `revoked_at,revoked_reason` 列 UPDATE。无 DELETE。 |
| `recon.auth_login_attempts` | 无 | SELECT、INSERT。无 UPDATE/DELETE。 |
| `recon.auth_audit_logs` | 无 | INSERT。运行时代码无需读取或改写审计行。 |
| `recon.auth_login_attempts_id_seq` | 无 | USAGE。 |
| `recon.auth_audit_logs_id_seq` | 无 | USAGE。 |
| `recon.account_attachments`（011） | 无 | SELECT、INSERT；仅软删除三列 UPDATE。无物理 DELETE。 |
| `recon` schema | 仓库内无 V3 专项授权 | USAGE；不授予应用 CREATE。 |

候选只修复 V3 新增对象。**001 原有业务表在“迁移账号与应用账号分离”后是否已有足够授权仍未证实**，必须在真实测试库逐表只读核对，不能因新对象权限通过就宣布应用可运行。未来对象不设置 `GRANT ALL ON ALL TABLES` 或广域默认权限；每个新迁移显式列出权限。PostgreSQL 16 的 [默认权限文档](https://www.postgresql.org/docs/16/sql-alterdefaultprivileges.html)说明默认权限仅作用于未来对象且取决于创建对象的当前角色。

## D. 011 触发器与迁移历史

`011` 的循环内触发器先 DROP 后 CREATE，但 `recon.account_attachments` 的 `v3_record_provenance` 无条件 CREATE；直接重跑 011 会因同名触发器失败。现有 `infra/k8s/50-db-migrate.yaml` **只执行 001**。`recon.schema_migrations(version,applied_at)` 只记录版本，没有文件校验和；各 SQL 的 `ON CONFLICT DO NOTHING` 不是重放保护。

选择 **B：保留原 011，新增向前兼容修复候选 012，并在迁移执行器按版本跳过已完成版本**。012 在专用测试库先 DROP IF EXISTS 再 CREATE 附件触发器，并补最小权限。这样不改写已可能在其他环境执行的 011 历史。由于原 011 自身仍非幂等，任何人直接 `psql -f 011` 重跑仍会失败；必须使用受控执行器，不得将 012 当作允许重跑 011 的理由。原 011 当前是未跟踪文件，但不据此推断其他环境未执行。

## E. 008 一次性执行保护

`008` 在事务中全表 `UPDATE reconciliations.manual_resolution_status`，其 `WHERE` 为空；已应用后直接重跑会覆盖人工维护状态。原 SQL 不改。`scripts/v3-test-apply-008-once.mjs` 在经审核的专用测试连接上取得会话级 advisory lock，检查 `schema_migrations`，已有 `008_manual_resolution_status` 则**不读取/执行原 SQL**；未执行时核对前置版本，再运行原文件自带事务并确认版本写入。脚本要求显式 `--approved-apply`。这是将来受控执行的候选，本轮未运行；绕过包装器直接执行原 SQL 仍不安全。后续完整迁移执行器还应加入文件 SHA-256 审批清单，当前仓库没有校验和机制。

## F. 原迁移处理与执行门槛

**001、004–008、010、011 均未修改。** 测试库为空不等于其他环境也为空，故不重写已可能应用的 005–008/011。先由初始化管理账号在专用测试集群运行角色准备；用 `scripts/v3-test-db-preflight.mjs` 只读核验数据库、角色及空库；审核 001→004→005→006→007→008→010→011→候选 012 的顺序及文件哈希；再另行批准迁移。现有生产 K8s 脚本不得作为测试执行器。候选 SQL 与脚本均要求精确目标 `quarterly_recon_v3_test`，不接受通用 `DATABASE_URL`。数据库名称/端口检查不能替代 Hermes 对 SSH 转发端点和容器身份的独立确认。

## H/I. 验证口径

本轮只运行 Node 语法、离线安全护栏测试、`tsc --noEmit` 和 lint。SQL 没有连接 PostgreSQL 16 实例解析执行，因此 SQL 语法及权限结果为 **NOT_RUN_DB**。真实迁移、角色创建、账号与 Session 初始化均为 **NOT_RUN**。构建或静态测试通过不等于数据库兼容性验收。
