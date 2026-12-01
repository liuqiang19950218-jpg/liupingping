# V3 第二阶段检查记录（未完成）

工作区：季度对账-account-v3；分支 codex/account-permission-v3；HEAD 3fc381bf682305f03b4263b1aaace0c7c135106d。

## 数据库只读诊断

DATABASE_URL 未注入，新 worktree 无 .env 文件。db/postgres.ts 从进程环境读取 PostgreSQL；db/index.ts 使用 Cloudflare D1。历史脚本提及 quarterly_recon_ledger_runtime_test_20260828，但没有当前存在性/隔离证据。未连接任何数据库。BLOCKED_DB_ISOLATION。

迁移 Job infra/k8s/50-db-migrate.yaml 仅执行 001。009 在旧 V2 未跟踪文件中保留，本分支基线没有 009；不能据此判断执行状态。010 兼容性尚未通过实际 schema 核验；不能执行。历史归属未知，不允许按区域推定创建账号。

## 本轮修改

9 个有效导入/预览/历史入口接入管理员 Guard；POST 加入现有同源检查。修复 SPD 路由 request 变量未定义。

## 全部 API 方法清单

下列为逐方法静态清单；已有 Guard 不等于权限验收通过。

| 路径 | 方法 | 状态 |
|---|---|---|
| /api/admin/accounts | GET | 已有认证代码；需完整行为验证 |
| /api/admin/accounts/[accountId] | PATCH | 已有认证代码；需完整行为验证 |
| /api/admin/accounts/[accountId]/password | POST | 已有认证代码；需完整行为验证 |
| /api/admin/accounts/[accountId]/sessions | GET | 已有认证代码；需完整行为验证 |
| /api/admin/accounts/[accountId]/sessions | DELETE | 已有认证代码；需完整行为验证 |
| /api/admin/quarter | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/admin/quarter | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/attachments/images | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/attachments/images | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/attachments/images | DELETE | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/auth/login | POST | 已有认证代码；需完整行为验证 |
| /api/auth/me | GET | 已有认证代码；需完整行为验证 |
| /api/auth/me | DELETE | 已有认证代码；需完整行为验证 |
| /api/auth/password | POST | 已有认证代码；需完整行为验证 |
| /api/historical-settlement-snapshots | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/imports/company-receivable/execute | POST | 本轮接入 ADMIN Guard；运行待验 |
| /api/imports/company-receivable/preview | POST | 本轮接入 ADMIN Guard；运行待验 |
| /api/imports/history | GET | 本轮接入 ADMIN Guard；运行待验 |
| /api/imports/quarter-base/execute | POST | 本轮接入 ADMIN Guard；运行待验 |
| /api/imports/quarter-base/preview | POST | 本轮接入 ADMIN Guard；运行待验 |
| /api/ledger/historical/import | POST | 本轮接入 ADMIN Guard；运行待验 |
| /api/ledger-state | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/ledger-state | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/local-state | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/local-state | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/archive | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/company-receivables/import | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/dashboard-followups | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/difference-items | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/followups | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/import | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/ledger/import | POST | 本轮接入 ADMIN Guard；运行待验 |
| /api/quarter/[code]/ledger/resolve | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/ledger/verify | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/material-status | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/material-status | PUT | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/material-status/[materialId] | DELETE | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/materials/import | POST | 本轮接入 ADMIN Guard；运行待验 |
| /api/quarter/[code]/operational/difference-items | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/operational/followups | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/operational/material-status | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/operational/reconciliations | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/operational/spd-dashboard | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/reconciliations | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/reconciliations/[id] | PATCH | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/difference-items | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/difference-items | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/difference-items/transfer-previous-quarter/execute | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/difference-items/transfer-previous-quarter/preview | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/difference-items/[itemId] | PATCH | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/difference-items/[itemId] | DELETE | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/followups | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/followups | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/followups | PATCH | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/followups | DELETE | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/followups/events | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/material-status | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/material-status | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/material-status/[materialId] | PATCH | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/reconciliations/[id]/material-status/[materialId] | DELETE | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/quarter/[code]/spd-dashboard | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/quarter/[code]/spd-dashboard/import | POST | 本轮接入 ADMIN Guard；运行待验 |
| /api/quarters | GET | 读取 Guard 已有；写方法须逐个复核 |
| /api/reconciliation | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/reconciliation | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/server-sync | POST | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |
| /api/version | GET | 未接入统一 V3 Guard（含公开版本/登录例外，待分类） |

## 未完成工作（内部开发，不应归因于数据库阻塞）

业务写入服务尚未全面接收 AuthContext；物理 DELETE 仍存在于 write.ts，软删除与完整原始记录审计未完成。区域删除创建者判断尚未接入服务。QuarterlyReconciliation 直接读取仍需切换运营路径；Provider 切换用途时需防止旧全域状态被新模块复用。旧 admin/quarter 仍检查已失效 role 字段。附件、同步、归档、转入上季度差额权限需独立完成。PC/手机管理入口一致性、密码重置表单、审计界面尚未完成。旧 IAM 配置全面清理尚未完成。

最后保存者胜出：db/postgres.ts 事务提交作为成功边界，但当前写服务需逐项验证并发衍生字段；没有新增或执行 LWW 行为测试。不得标记 PASS。

## 真实数据库所需测试

15 账号初始化、会话并发与撤销、隔离读写、删除与审计原子性、跨会话刷新及 LWW：BLOCKED_DB_ISOLATION。七个视口业务浏览器验证：NOT_RUN。

本轮不提交、不推送、不合并、不部署。本文件为未完成状态记录，不是交付验收证明。

