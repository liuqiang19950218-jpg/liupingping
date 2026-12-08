# V3 第三阶段：高风险权限整改报告

日期：2026-11-10

工作区：C:\Users\lenovo\Desktop\project\季度对账-account-v3

分支：codex/account-permission-v3

基线 HEAD：3fc381bf682305f03b4263b1aaace0c7c135106d

本报告只覆盖本阶段的内部代码整改与静态验证。没有执行数据库迁移、没有连接或写入任何数据库、没有创建测试账号、没有部署、提交、推送或合并。

## 六项整改结果

| 项目 | 代码整改 | 验证状态 |
| --- | --- | --- |
| 业务写入授权 | 所有 PostgreSQL 业务写入通过受信任 AuthContext 进入事务；事务内再次锁定并核验账号与 Session，再解析对账记录所属区域。客户端账号、区域、角色和创建者字段不参与授权。 | 行为测试 PASS；真实 PostgreSQL 并发验证 BLOCKED_DB_ISOLATION |
| 物理删除 | 差额、跟进、资料和附件删除改为软删除；SPD 整表替换保留旧行并记录快照；附件存储服务禁用物理删除。 | 静态扫描 PASS；迁移触发器实测 BLOCKED_DB_ISOLATION |
| 创建归属 | 手工新增差额、跟进、资料、附件、跨季度转入和管理员导入都在服务端写入 created_by_account_id 与来源。 | 行为测试 PASS；迁移执行 BLOCKED_DB_ISOLATION |
| 删除审计 | 软删除和审计日志处于同一事务，记录操作账号、Session、对象、区域、原因、删除结果及原始快照；跟进同时保存事件快照。 | 行为测试 PASS；真实事务回滚 BLOCKED_DB_ISOLATION |
| 全域数据残留 | 看板路径保留全域读取；运营路径改走 operational 路由的区域 SQL。Provider 在账号或读用途切换时重建，避免旧全域缓存交给运营页面。明细子资源、历史快照和附件也在服务端按区域判断。 | 静态与行为测试 PASS；真实浏览器和数据库数据验证 BLOCKED_DB_ISOLATION |
| Session 撤销并发 | 登录、密码变更、停用、会话撤销与业务写入采用统一账号到 Session 到业务记录锁顺序；每次写入在事务内复验 Session。会话上限计数和插入在同一账号锁下执行，PC 与手机共用 auth_sessions。 | 行为测试 PASS；竞争条件实测 BLOCKED_DB_ISOLATION |

## 逐 API 授权清单

### V3 业务写入、删除与导入

| 路由 | 方法 | 服务端授权结果 |
| --- | --- | --- |
| /api/quarter/:code/reconciliations/:id | PATCH | 已接入：登录、同源、事务内 Session 复验、目标区域校验 |
| /api/quarter/:code/reconciliations/:id/difference-items | POST | 已接入：同上；创建者和来源由服务端写入 |
| /api/quarter/:code/reconciliations/:id/difference-items/:itemId | PATCH、DELETE | 已接入；DELETE 为软删除，仅本账号创建的本区域记录，管理员例外 |
| /api/quarter/:code/reconciliations/:id/followups | POST、PATCH、DELETE | 已接入；DELETE 为软删除和事件快照审计 |
| /api/quarter/:code/reconciliations/:id/followups/events | POST | 已接入：目标区域和事务内 Session 校验 |
| /api/quarter/:code/reconciliations/:id/material-status | POST | 已接入：目标区域和服务端归属 |
| /api/quarter/:code/reconciliations/:id/material-status/:materialId | PATCH、DELETE | 已接入；DELETE 为软删除 |
| /api/quarter/:code/material-status | PUT | 管理员限定：季度级资料无区域归属 |
| /api/quarter/:code/material-status/:materialId | DELETE | 管理员限定；软删除 |
| /api/quarter/:code/reconciliations/:id/difference-items/transfer-previous-quarter/preview | POST | 已接入：只允许可编辑的当前和来源区域，预览令牌绑定账号 |
| /api/quarter/:code/reconciliations/:id/difference-items/transfer-previous-quarter/execute | POST | 已接入：同上；插入由服务端标记创建者和来源 |
| /api/attachments/images | POST、DELETE | 上传必须指定可编辑对账记录；删除为审计软删除，原文件保留恢复用途 |
| /api/quarter/:code/spd-dashboard/import | POST | 管理员、同源、事务内 Session 复验；旧 SPD 行软删除并审计 |
| /api/quarter/:code/materials/import | POST | 管理员、同源、事务内 Session 复验 |
| /api/quarter/:code/ledger/import | POST | 管理员、同源、事务内 Session 复验 |
| /api/ledger/historical/import | POST | 管理员、同源、事务内 Session 复验 |
| /api/imports/quarter-base/preview 与 execute | POST | 管理员、同源；execute 使用管理员事务 |
| /api/imports/company-receivable/preview 与 execute | POST | 管理员、同源；execute 使用管理员事务 |
| /api/imports/history | GET | 管理员限定 |
| /api/admin/accounts/:accountId | PATCH | 管理员、同源、事务内 Session 复验 |
| /api/admin/accounts/:accountId/password | POST | 管理员、同源；密码变更撤销目标账号所有 Session |
| /api/admin/accounts/:accountId/sessions | DELETE | 管理员、同源、事务内撤销与审计 |
| /api/auth/password | POST | 当前登录账号、同源；在锁定账号行的同一事务中校验旧密码并撤销会话 |
| /api/auth/me | DELETE | 同源；只撤销当前 Cookie 对应会话，无业务数据写入 |
| /api/auth/login | POST | 仅登录入口；同源、账户锁、失败限流、账号共享并发上限 |

### 读取与区域隔离

| 路由组 | 授权结果 |
| --- | --- |
| /api/quarters?purpose=dashboard 和全域对账看板路由 | 所有已登录账号可读取全域对账看板数据。 |
| /api/quarters?purpose=operational 和 /api/quarter/:code/operational 下的 reconciliations、difference-items、followups、material-status、spd-dashboard | 管理员全域；区域账号仅 SQL 返回所属区域。 |
| 对账记录下的 difference-items、followups、material-status | 管理员全域；区域账号仅 SQL 返回所属区域。 |
| /api/historical-settlement-snapshots | 管理员全域；区域账号只读取所属区域并由该区域行汇总，不返回全域总计。 |
| /api/quarter/:code/ledger/resolve、verify 和 archive | 管理员限定，避免跨区域账本或归档旁路。 |
| /api/admin/accounts* | 管理员限定。 |
| /api/version 与 /api/auth/me | 不返回业务数据。 |

### 已停用的旧旁路

/api/reconciliation、/api/admin/quarter、/api/local-state、/api/ledger-state 和 /api/server-sync 统一要求已登录后返回 410 LEGACY_ENDPOINT_RETIRED。/api/quarter/:code/import 与 /api/quarter/:code/company-receivables/import 保持既有停用响应。它们不再提供第二套业务写入入口。

### 完整路由枚举

下列为应用当前全部 API 路由，以上表格未逐条展开的读取路由在此明确列出：

- 认证和账号：/api/auth/login、/api/auth/me、/api/auth/password、/api/admin/accounts、/api/admin/accounts/:accountId、/api/admin/accounts/:accountId/password、/api/admin/accounts/:accountId/sessions。
- 看板读取：/api/quarters、/api/quarter/:code/reconciliations、/api/quarter/:code/difference-items、/api/quarter/:code/followups、/api/quarter/:code/material-status、/api/quarter/:code/spd-dashboard、/api/quarter/:code/dashboard-followups。
- 运营读取：/api/quarter/:code/operational/reconciliations、/api/quarter/:code/operational/difference-items、/api/quarter/:code/operational/followups、/api/quarter/:code/operational/material-status、/api/quarter/:code/operational/spd-dashboard。
- 运营明细：/api/quarter/:code/reconciliations/:id、/api/quarter/:code/reconciliations/:id/difference-items、/api/quarter/:code/reconciliations/:id/difference-items/:itemId、/api/quarter/:code/reconciliations/:id/followups、/api/quarter/:code/reconciliations/:id/followups/events、/api/quarter/:code/reconciliations/:id/material-status、/api/quarter/:code/reconciliations/:id/material-status/:materialId，以及跨季度差额预览和执行子路由。
- 导入、账本和归档：/api/imports/quarter-base/preview、/api/imports/quarter-base/execute、/api/imports/company-receivable/preview、/api/imports/company-receivable/execute、/api/imports/history、/api/ledger/historical/import、/api/quarter/:code/ledger/import、/api/quarter/:code/ledger/resolve、/api/quarter/:code/ledger/verify、/api/quarter/:code/materials/import、/api/quarter/:code/spd-dashboard/import、/api/quarter/:code/archive。
- 历史、附件和服务信息：/api/historical-settlement-snapshots、/api/attachments/images、/api/version。
- 已停用兼容接口：/api/admin/quarter、/api/reconciliation、/api/local-state、/api/ledger-state、/api/server-sync、/api/quarter/:code/import、/api/quarter/:code/company-receivables/import。

## 删除扫描

运行范围：app、lib、services、infra/postgres/migrations。

- 当前运行时代码中没有业务 SQL DELETE FROM、ORM delete、TRUNCATE 或附件 unlink。
- 差额、跟进、资料、附件和 SPD 替换均为更新 deleted_at，并保存审计快照。
- 历史迁移中的 ON DELETE CASCADE 被保留，不能抹除已经可能执行的迁移历史。待执行的 011_account_write_safety.sql 对受保护业务表安装触发器，拒绝物理 DELETE。
- 内存预览令牌和前端集合的 Map.delete 或 Set.delete 不涉及业务持久化数据。

## 迁移与数据库状态

- 010_independent_account_authorization.sql：工作区待执行；实际数据库执行状态未知。
- 011_account_write_safety.sql：本轮新增、待执行；扩展创建者和来源字段、软删除字段、附件归属表、部分唯一索引和物理删除阻断触发器。
- 环境未配置 DATABASE_URL，工作区没有发现独立测试数据库配置。因此数据库结构兼容性、历史数据归属、009/010/011 执行状态、触发器、真实锁竞争和恢复流程均为 BLOCKED_DB_ISOLATION。
- 没有以正式数据库替代测试库。

## 旧 IAM 清理

- 已删除无引用的旧登录实现 app/chatgpt-auth.ts。
- 旧 D1 浏览器同步和写入 API 已显式停用，运行时身份读取只包装 V3 readAuthContext。
- 全仓库搜索未发现公司 SSO、公司 Token、IAM_PENDING 或旧六角色映射的运行时代码。
- infra/postgres/migrations/001_foundation.sql 的历史 users/roles，以及可能已执行的旧迁移仅保留为历史兼容记录；本轮未删除或改写。

## 测试记录

| 命令 | 实际结果 |
| --- | --- |
| npm run build | PASS |
| npm test | PASS：4/4 |
| npm run lint | PASS：0 error，70 warnings |
| node --test tests/account-auth-core.test.mjs tests/v3-security-behavior.test.mjs | PASS：17/17，另有 1 条明确跳过的数据库集成测试 |
| git diff --check | PASS |

tests/v3-security-behavior.test.mjs 覆盖 401/403、客户端伪造身份字段、服务器创建归属、软删除快照、审计失败回滚、区域删除限制、管理员删除、撤销或停用后的写入拒绝、单会话撤销、密码变更撤销、区域 SQL 参数和跨站写入拒绝。

## 未完成与停止状态

代码整改已完成到不依赖数据库写入可验证的范围。真实 PostgreSQL 集成、迁移执行、历史数据归属审计、PC/手机真实浏览器验收，以及会话锁竞争和最后保存者胜出，需要隔离测试数据库与运行环境，当前均为 BLOCKED_DB_ISOLATION。未提交、未推送、未合并、未部署。
