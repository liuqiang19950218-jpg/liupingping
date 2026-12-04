# V3 第三阶段 P0-03、P0-04 整改交付报告

日期：2026-11-11。工作区：`C:\Users\lenovo\Desktop\project\季度对账-account-v3`。分支：`codex/account-permission-v3`。HEAD 和目标基线均为 `3fc381bf682305f03b4263b1aaace0c7c135106d`。

## 范围和原有修改保护

开始前有 55 个已跟踪变更路径、27 个未跟踪文件、0 个暂存变更，`app/chatgpt-auth.ts` 为删除状态。整改后对照既有交付包的 `evidence/working-tree-name-status.txt` 和 `evidence/untracked-files.txt`，原有 55/27 个路径均保留。新增的跟踪变更路径只有 `worker/index.ts`；新增文件为 `tests/v3-p0-security.test.mjs` 和本报告。`lib/server/recon/write.ts` 原本就在 55 个已修改路径中，本轮仅改变核验条件及注释。

## P0-03：D1 全局快照旁路

调用链检查：`app/ServerStateBridge.tsx` 包含 `/api/local-state` 的 GET/POST，但全仓库无该组件的挂载引用。当前 `app/page.tsx` 使用 `DashboardDataProvider`，该 Provider 经 `lib/api/reconciliation-api.ts` 请求 PostgreSQL 业务 API。`app/ReconciliationForm.tsx` 尚引用旧 `/api/reconciliation`，但没有挂载引用且该 API 已在前阶段退役。Worker 中唯一直接访问 D1 的代码是 `worker/index.ts` 的 `/api/local-state` 分支；其他请求仍交给 vinext app router，图片路径仍交给图片优化处理器。旧 D1 快照或历史数据没有删除。

修复：`/api/local-state` 的 GET、POST、OPTIONS、HEAD 及其他方法统一返回 `410 LEGACY_ENDPOINT_RETIRED`，不读取请求正文、Cookie 或 D1，不创建表，不设置通配 CORS。应用层同名旧 API 原本已退役，Worker 现在不能绕过它。

行为测试直接执行生产 `worker/index.ts` 的 fetch handler，使用一个一经 `prepare()` 就抛错的 D1 对象验证无 D1 调用；匿名及伪造 Cookie 的各方法均得 410；普通业务路由继续委派 app router，图片路由继续委派图片处理器。普通路由的测试是 Worker 委派契约，不代表实际 PostgreSQL 查询成功。

## P0-04：服务端发票核验状态

`createDifferenceItem` 原已调用 `enforceLedgerVerification`；`updateDifferenceItem` 原仅在发票号、日期、金额、类别字段出现时执行该核验，而仅提交 `verificationStatus` 会直接写入客户端值。`verifyLedgerInvoice` 根据季度读取活动的 HISTORICAL_BASE 与 CURRENT_YEAR_QUARTER 账簿条目；未命中时原服务返回冲突。账簿 verify/resolve API 是单独的读取接口，不能替代差额写入时的服务端核验。

修复：只要提交 `verificationStatus`，即使其他核验字段未变，差额更新也用数据库中当前发票字段重新执行服务端核验；客户端状态只做枚举格式检查。发票号、日期、金额或类别发生变化时仍重新核验。无发票类别由服务端给出 `not_applicable`；发票类命中账簿由服务端给出 `matched`，未命中拒绝写入（409）。只改差额说明或其他无关字段时不改原核验状态。没有批量回填或改动历史记录。

行为测试执行生产 `updateDifferenceItem` 服务函数，只替换 PostgreSQL 驱动边界，验证单独伪造 matched/mismatched、四类字段变更、匹配/不匹配的账簿查询与最终状态、无发票类别以及无关字段编辑。测试中的账簿结果由驱动替身返回，因此不能声称已在真实数据库验证。

## 共享数据库和权限保护

本轮未改 `DashboardDataProvider`、PC/手机页面、区域读取或写入 Guard、会话、导入、软删除、迁移文件和数据库连接实现。原有全区域客户级看板读取保持不变，区域写入授权仍在业务 API 的服务端事务内执行。所有端仍使用同一套 API；未新增浏览器本地业务持久化或区域数据库。真实 A 保存 B 刷新、最后保存者胜出、跨区域读取与编辑、PC/手机交叉刷新需要已确认的独立 PostgreSQL 测试数据库及浏览器环境，本轮未能执行：`BLOCKED_DB_ISOLATION`。不能以驱动替身或构建成功替代这些集成结果。

## 实际验证

| 命令或检查 | 结果 |
| --- | --- |
| `node --test tests/v3-p0-security.test.mjs` | PASS，3/3；生产 Worker handler 和差额 service，替换外部依赖/数据库驱动 |
| `node --test tests/account-auth-core.test.mjs tests/v3-security-behavior.test.mjs tests/v3-p0-security.test.mjs` | PASS，20 项；另 1 项数据库集成测试跳过，标注 BLOCKED_DB_ISOLATION |
| `npm test`（包含 `npm run build`） | PASS，原有 4/4；构建完成 |
| `npm run lint` | 初次 1 error，修正新测试变量名后重新检查为 0 error、70 个既有 warning |
| `git -c core.whitespace=cr-at-eol diff --check` | PASS；Worker 原文件为 CRLF，默认 diff --check 将其 CR 误报为行尾空白 |
| PostgreSQL/PC/手机/多人协同真实集成 | BLOCKED_DB_ISOLATION；未发现经确认的独立测试数据库 |

没有执行 Git commit/push/merge、迁移、正式数据库操作或部署。等待 Hermes 独立复审。
