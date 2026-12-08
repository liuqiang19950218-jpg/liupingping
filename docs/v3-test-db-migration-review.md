# V3 独立测试数据库迁移静态审查（2026-11-11）

范围：当前工作区实际存在 `001,004,005,006,007,008,010,011` 八份 SQL。未发现 `002,003,009` 文件；编号缺口不是创建新迁移的依据。**没有连接数据库，实际已执行版本、对象结构、角色和历史数据均未确认。**

| 文件 | 依赖、主要对象与约束 | 重复执行观察 |
|---|---|---|
| `001_foundation.sql` | 建 `recon`、`pgcrypto`、`schema_migrations`，季度、区域、客户、对账、差额、跟进、资料、导入与旧 `users/roles/user_roles`。UUID 主键、业务唯一键、索引及多个 `ON DELETE CASCADE`。 | 多数 DDL 为 `IF NOT EXISTS`，角色种子与版本记录冲突忽略；不检查已存在对象定义是否匹配。 |
| `004_reconciliation_owner_name.sql` | 依赖 001 的 `reconciliations.source_payload`，加 `owner_name` 并只回填空值。 | 列和版本幂等；回填只针对空值。 |
| `005_spd_dashboard_dataset.sql` | 依赖 001 的 `quarters/reconciliations`，建独立 SPD 表；`(quarter_id,source_row_key)` 唯一索引、季度和对账索引、外键。 | 表、索引与版本幂等；`GRANT` 要求 `quarterly_app` 已存在。 |
| `006_ledger_verification_runtime.sql` | 依赖 001 的季度；建账簿数据集和核验明细，数据集版本唯一、活跃数据集部分唯一、核验键唯一与查询索引。 | 表、索引与版本幂等；同样依赖 `quarterly_app` 角色。明细外键 `ON DELETE CASCADE`。 |
| `007_remaining_business_imports.sql` | 依赖 005、001；加 SPD 批次外键、资料批次部分唯一索引、全局导入去重部分索引。 | DDL 幂等；若既有数据违反新唯一索引则执行失败；依赖 `quarterly_app`。 |
| `008_manual_resolution_status.sql` | 依赖 001 对账表；加状态列及 CHECK，从原始 JSON 回填；要求 `quarterly_app`。 | 列、约束和版本幂等；重跑会对全表重新计算状态，可能覆盖后续人工修改，不能视为数据层幂等。 |
| `010_independent_account_authorization.sql` | 依赖 001 的差额、跟进、资料、审计和迁移表；建 15 个账号种子、Session、登录尝试、认证审计；增加来源、创建者、软删除列与活动索引。Session 令牌哈希唯一、账号外键；并发上限 CHECK 为 5–7。 | 种子和版本冲突忽略；三项来源 CHECK 先 DROP 后 ADD。未给应用角色授予新表/两个 `bigserial` 序列权限。 |
| `011_account_write_safety.sql` | 依赖 010、005、006、001；给多表加来源与创建者列及触发器，阻止指定表物理删除；SPD 活动行部分唯一、跟进活动行部分唯一、附件表及外键。 | 多表触发器先 DROP 后 CREATE；`account_attachments` 的触发器直接 CREATE，重复执行会失败。SPD 索引重建要求活动行无重复。未给应用角色授予附件表权限。 |

## 执行前必须解决

1. **角色与授权：**`005–008` 写死 `quarterly_app`，而独立测试环境的实际角色名尚未确认。`010/011` 未显式授权新表、`auth_login_attempts_id_seq`、`auth_audit_logs_id_seq` 和附件表给应用角色。最小方案是在核实角色后准备经审核的向前授权迁移，按最小必要权限授予 schema、表和序列；不得把应用角色提升为迁移角色。
2. **011 重跑：**为附件表触发器加入存在性保护或在受控迁移运行器中严格按 `schema_migrations` 跳过已执行版本。建议先修复待执行的 011 脚本并验证其哈希与批准版本；已执行过的迁移不可改写历史。
3. **011 唯一索引：**先只读检查 SPD 活动行及跟进活动行重复键，禁止为了建索引删除历史数据。
4. **旧级联外键：**001/005/006 保留 `ON DELETE CASCADE`。011 的触发器可拦截列出的表，但需要在独立库实测父子级联与回滚，不能据静态代码认定全部业务数据已受保护。
5. **DB 层归属：**010 账号 CHECK 没有将每个 `REGION_*` ID 固定映射到对应区域；当前应用 `context()` 会校验，初始化脚本也校验种子。业务表创建者列无通用外键（历史空值需兼容）。需验证应用角色不能通过直接 SQL 改写归属；若有风险，另提向前约束或权限修复。
6. **迁移执行器：**`infra/k8s/50-db-migrate.yaml` 目前只运行 001，不能自动执行其余七份。需为专用测试库准备经审核的顺序执行方案；不得复用面向生产 K8s 的 `apply-foundation.sh`。

语法使用的 `jsonb`、部分索引、`gen_random_uuid()`、PL/pgSQL、`current_setting`、`CREATE OR REPLACE FUNCTION` 均与 PostgreSQL 16 兼容；这只是静态判断，未在 PostgreSQL 16.15 实例解析或执行。**当前结论：MIGRATION_EXECUTION_NOT_APPROVED。**先核实权限、现有版本和数据，再批准最小修复与执行计划。
