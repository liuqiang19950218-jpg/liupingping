# 017 迁移、导入与回退计划（候选）

## 范围与身份

017 只创建 `recon.ledger_import_batches`、`recon.ledger_import_source_keys`，记录 `schema_migrations` 并授予 ACL。首次导入另外写既有 `ledger_datasets`、`ledger_verification_entries`。**只删 017 两表不能回退导入。** 017 SQL 是新候选；001–015 已批准字节和哈希不能更改。正式库尚未核验，以下只是待 Hermes 审批的操作方案，不能据隔离库演练自动执行。

## 前置只读核验与备份

1. Hermes 核对正式库身份、PG16 主版本、主备角色、连接端点、数据库/角色名、部署窗口及恢复目标；运行 `infra/postgres/017_preflight_readonly.sql` 并保存原始输出。核对 006 marker、所需列类型、PK/UNIQUE/FK/CHECK、索引和 ACL。017 表或 marker 任何一个已存在时停止，不能使用 `IF NOT EXISTS` 跳过错误对象。
2. 只读运行 `ledger-parity-check.py --expect-database <精确库名>`，保存完整 JSON、活跃 HISTORICAL_BASE dataset ID、版本、`source_sha256`、声明/实际行数、唯一业务键、批次 A/B/UNION 摘要；另保存同一事务快照下按 dataset/quarter 分组的 SQL 计数。无 017 批次时结论为来源未证明，不推定完整入库。
3. DBA 对目标库建立**可恢复的一致性基准备份**：优先现有 PG16 物理备份 + WAL/PITR，记录 system identifier、LSN、时间、备份与 WAL 保留位置、SHA-256、恢复演练；另用 `pg_dump -Fc` 备份 `recon.ledger_datasets`、`recon.ledger_verification_entries`、`recon.schema_migrations` 和现存 017 表（如有）及 schema/ACL。备份加密，凭据/数据不进入 Git、审计包、Docker、公开日志。确认存储容量、备份可读与隔离库恢复，不只检查退出码。
4. 017 由单独受控的迁移身份执行。预先由 DBA 创建无登录权限组角色 `quarterly_ledger_importer NOLOGIN`，仅把经过审查的**独立导入登录身份**加入该组；该登录不能是应用 `quarterly_app`、生产超管或通用部署身份。017 显式授予 schema USAGE、`schema_migrations` SELECT、既有 dataset 表 SELECT/INSERT/仅 `row_count` UPDATE、entries SELECT/INSERT、新批次/来源表 SELECT/INSERT；无 DELETE、TRUNCATE、SUPERUSER、CREATEROLE、BYPASSRLS。登录凭据经密钥渠道注入，执行前后核查 `has_table_privilege`、`has_column_privilege` 与 `rolbypassrls=false`。当前 Python 写保护只允许隔离测试目标，**不能直接用于正式导入**；正式工具/目标控制另需审阅批准。
5. 导入输入由数据保管人离线提供，先比对 `ledger_keys.json` 与 `ledger_invoice_lookup.json` 的原件 SHA 和 A/B/UNION 摘要。明确导入版本、dataset ID（已有历史库时必须指定）、预期新增数、冲突/人工核验状态保护及回退基点。不得从公共 Git 历史取原件当作可信来源。

## 失败回滚与人工恢复

- 017 DDL 整体在一个 PostgreSQL 事务中。预检失败、角色缺失、建表/ACL/marker 失败时 `ROLLBACK`，核查两表和 marker 均未产生；不要在未知部分状态下重跑。
- 首次导入的 dataset/entries、批次与 A/B 来源键处于同一事务；写入或最终审计失败时回滚，随后从独立连接复查前后计数、摘要、人工 source_payload 与 marker。成功重放同一版本应 `ALREADY_IMPORTED_NO_WRITE`。
- **已提交但需撤销、且仅执行了 017 DDL、批次表为空时**：维护窗口内核对没有依赖对象/外部读取，备份后由 DBA 在事务内 `DROP TABLE recon.ledger_import_source_keys RESTRICT; DROP TABLE recon.ledger_import_batches RESTRICT; DELETE FROM recon.schema_migrations WHERE version='017_historical_ledger_import_audit';`；重新核对旧表和摘要。角色及成员关系由 DBA 按 ACL 记录单独撤销，不自动删除角色。
- **已有一次性导入提交时**：不能仅 DROP 017 表或按票号盲删。导入可能附加到已有 dataset，现有 schema 未逐条记录“本批次新插入 entry ID”；安全默认是按已验证备份/WAL 在隔离实例 PITR 到导入前 LSN，比较原库与恢复库业务写入，再由 DBA 审批正式恢复窗口。若必须保留期间其他业务写入，由人工按前后快照、dataset/entry ID、人工核验与审计日志制定逐行补偿 SQL，在隔离副本预演并双人复核；没有无损分离证明则保持 BLOCKED。原件、现有业务归属与人工核验记录绝不能覆盖。
- 恢复后验证数据库身份、迁移记录、两表对象、dataset/entry 数量与业务 SHA、A/B/UNION、受影响季度 resolve/verify、PC/手机查询和账号权限。任何不一致停止切换。

## 隔离演练证据与正式边界

隔离 PG16 演练应覆盖：空库前检、错误预存 017 表的拒绝、迁移成功、PK/UNIQUE/FK/CHECK 与 ACL 核对、事务内插入后故意错误导致零净变化、已提交后 PITR/备份恢复、恢复前后摘要一致。记录命令、退出码、数据库名、LSN/摘要、对象数和 SHA。隔离演练不是正式库备份已可恢复的证明。

## 索引、约束与查询核验

017 的 `import_version UNIQUE` 防版本重用；`ledger_import_batches.id` PK、`dataset_id` FK；来源表 `(batch_id,source_path,source_row_key)` PK + batch FK + Path A/B CHECK。原 006 的 `(dataset_id,source_row_key)` UNIQUE 与发票 lookup 索引仍是业务查重/查询基础，未修改其迁移或 SHA。针对 `ledger_import_batches.dataset_id`、`ledger_import_source_keys.batch_id` 的访问通过批次 UNIQUE 与来源表 PK；按 dataset 批量检索如果日后出现慢查询，需单独审核索引，不在 017 未经测量增加。核对 `EXPLAIN` 与真实规模时只使用隔离/授权只读环境。

## 正式库只读摘要方法

`017_preflight_readonly.sql` 给出表结构、约束、索引、角色和实际/唯一键数量。若 017 批次存在，`ledger-parity-check.py` 的只读 REPEATABLE READ 审计从 DB 重算 Path A/B/交集/仅 A/仅 B/UNION，输出与 manifest 比对及数据库实际业务键 SHA；不读取 public JSON。正式库须由 Hermes 用正式只读凭据与精确 DB 名独立运行，保存退出码和结果；**隔离库的 355915 条不能代表正式库。**
