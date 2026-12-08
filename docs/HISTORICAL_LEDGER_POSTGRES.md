# 历史发票 PostgreSQL 统一与受控首次导入

## 权威来源与不变契约

PC、手机和15个账号共用部署实例的 DATABASE_URL 与服务端 API。`lib/server/ledger/ledger.ts` 的 resolve/verify 始终查询 active HISTORICAL_BASE UNION **所请求季度**的 active CURRENT_YEAR_QUARTER；Q2 不含 Q1 快照。保留当前日期、金额、负金额、票号前导零、歧义处理及身份/区域权限。图片粘贴逐行识别、去重、草稿仍使用这些 API。没有恢复完整 OCR 或 Excel 发票导入。

当前业务 API 已经是 PG 驱动，本轮不改业务页面和算法。旧 public JSON 只保留为明确的一次性来源，不是运行时、默认回填或日常核对的数据源。`backfill-historical-ledger.py` 默认只读数据库；`ledger-parity-check.py` 全程只读 PG，没有 JSON 文件参数。

## 依赖与明确配置

Python 3.10+，PostgreSQL **16**，安装 `python -m pip install -r infra/scripts/requirements-ledger.txt`。环境变量 `LEDGER_DATABASE_URL` 由授权保管人安全注入；不接受 URL 命令行参数，不打印凭据。该变量用于管理工具，不创建按用户拆分的业务数据库。运行时业务连接仍只有部署配置的 DATABASE_URL。

日常核对必须显式指定预期数据库身份：

```sh
python infra/scripts/ledger-parity-check.py --expect-database <explicit-database-name>
python infra/scripts/backfill-historical-ledger.py --expect-database <explicit-database-name>
```

核对事务为 REPEATABLE READ READ ONLY，记录实际数据集版本、活跃状态、实际/声明行数、唯一源键/业务键、孤儿、规范化异常、业务 SHA、批次和 A/B 覆盖。无连接、无有效历史库或无来源证明均返回 BLOCKED/UNKNOWN，绝不假设已完整导入。报告不输出票号明细。

## 新迁移 017

新增 `infra/postgres/migrations/017_historical_ledger_import_audit.sql` 是待审阅的向前迁移，未加入或修改旧批准 SHA 清单，未在正式库执行。它新增只追加的批次与 Path A/B 来源键表；应用角色只有 SELECT 权限。首次导入专用身份需要相应表 INSERT/历史数据集及核验明细权限，不能把应用账号提升为迁移管理员。部署前必须另行审核该迁移的 SHA、现存 schema、ACL 和执行计划；001–015 已批准字节保持不变。

现有库没有017时，日常工具仍先报告实际数据集和条目，来源证明标 NOT_RECORDED，完整入库结论 UNKNOWN。若数据已完整，首次受控来源核对只建立批次/覆盖证明，不重建或删除现有条目；若内容冲突则拒绝覆盖。

## 显式的一次性来源导入/证明

首次输入必须由数据保管人提供完整受控原件，先核实两份原始 SHA256；本地保留原件没有被本次任务删除。执行命令没有默认 public 路径。正常系统及日常核对不再读取文件。来源 JSON 不能由公开 Git 重新生成，必须从授权原始档案/一致备份取得。

导入写保护只允许 127.0.0.1、非5432高位端口、数据库名 `quarterly_recon_ledger_test_[a-z0-9_]+`，并校验实际服务是PG16。此版本**不能用于正式导入**；生产迁移需单独授权和审阅，不得绕过目标校验。

```sh
python infra/scripts/backfill-historical-ledger.py --expect-database quarterly_recon_ledger_test_example --first-import --approved-isolated-write --actor-account-id ADMIN --keys-file <controlled-source-path> --lookup-file <controlled-source-path> --expected-union-sha256 <reviewed-business-union-sha> --import-version <unique-reviewed-version>
```

现有活动历史库必须提供 `--dataset-id`，不得猜测；有缺失且无冲突时还需要 `--repair-missing`，只追加缺失行。默认遇到现有历史数据集即停止，不能先删除再导入。版本相同但摘要不同拒绝；同批次重复导入在数据库核验通过后 NO_WRITE。导入数据、批次和来源键在同一事务内，任何失败全部回滚；锁和唯一约束防止重复导入。保留既有条目及人工审阅 source_payload，不写差额/人工核验结果、账号、客户或区域归属。

Path A 只计原规则允许的 YYYY-MM-DD 日期；斜线日期不扩大匹配面。Path B 为 canonical keyset。保存 A/B 的数量、交集、仅A/仅B、UNION 摘要、原文件摘要和每个路径成员至 PG；日常全量核对从数据库重算这些覆盖事实，而不是拿本机 JSON 当权威。

原始两文件 UNION 为355915个业务键，A=317660、B=347012、交集=308757、仅A=8903、仅B=38255。8096个斜线日期按旧 Path A 规则不计入。旧来源文本摘要 `aedb62474d9c285a7485cf62100f80facdbffd37fc47a8fe5fdd9092ea7c594d` 含8个负零文本键；PG numeric 将 -0.00 与0.00视为相同数值，规范化业务摘要为 `b7dc613036da4526592f2fd9f08b352b937604a1025eb0d2bcf01bfeea7558a5`。两个摘要不能混用；数量、票号、日期及数值金额未因此改变。原文件 SHA 仍保留。以数据库实测报告为最终证据，不把这里的基线数值当成线上已入库证明。

## 发布与保管

两份原件保留在本机 public 路径但已从拟提交 Git 索引移除并忽略；这不是数据库统一的完成依据。统一依据是PG真实记录、持久化批次/覆盖与API回归。Vite publicDir 改为构建前生成的 `.cache/public-assets`，仅复制其余普通资源，dev/build均不服务原始索引。Docker输入显式排除原件和缓存，三个Docker入口在构建前拒绝继承旧私有原件；离线镜像必须使用干净依赖基础镜像。

`npm run build` 最后扫描 dist 的文件名与已知原件摘要，发现数据即失败。source manifest 从拟发布真实源码重新生成；新候选不包含两文件。已有公共 Git 历史及旧发行包仍可能包含数据，停止追踪不等于撤销过去暴露。历史重写、仓库可见性和旧资产撤回须单独确认。本轮不强推、不删除既有交付包。

## 测试与限制

`tests/historical_ledger_db_test.py` 用独立 PG16 测试事务验证幂等、失败回滚、只追加修复、人工审阅元数据保留、金额漂移、目标保护。`tests/historical-ledger-pg16.test.mjs` 用真实PG执行原 resolve/verify，并验证历史+指定季度集合、前导零和负金额。测试需明确隔离连接，否则 SKIP，不伪造 PASS。生产完整性若未取得授权连接就是 NOT_RUN/UNKNOWN；隔离库导入通过不能证明生产已回填。
