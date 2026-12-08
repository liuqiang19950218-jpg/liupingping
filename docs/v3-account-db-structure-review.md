# V3 独立账号 PostgreSQL 结构审查

静态代码证据：`010_independent_account_authorization.sql` 建 14 区域账号与 1 管理员种子，密码初始为 NULL；`lib/server/auth/password.ts` 用随机盐和 scrypt 存储密码哈希；`lib/server/auth/accounts.ts` 使用 PostgreSQL 事务处理登录、限流、会话创建/撤销、密码变更和停用；`lib/server/auth/write-policy.ts` 在业务事务内重新锁定账号及 Session，并验证区域写入权限。PC/手机共用服务端 API。

| 能力 | 数据库存储及代码路径 | 验证状态 |
|---|---|---|
| 账号、密码 | `recon.auth_accounts` 的 ID、类型、区域、哈希、激活状态和 5–7 上限；登录按账号 `FOR UPDATE`。 | 静态已见，未接真实测试库。 |
| 登录限流和 Session | `auth_login_attempts` 记录结果；`auth_sessions` 只存令牌哈希、到期与撤销时间；登录以账号锁串行计算活跃会话。 | 静态已见，锁竞争待实测。 |
| 退出、停用、改密 | 事务内更新 `revoked_at`；`readAuthContext` 查询未撤销、未过期、账号 active；写入再调用 `lockWriteSession`。 | 静态已见，并发时序待实测。 |
| 管理员与区域写入 | `requireAdmin`、`authorizeReconciliation`、`canEditRegion` 在服务端执行；事务内设置创建者及来源。 | 静态已见，真实 API 与 DB 待实测。 |
| 创建来源、软删除、审计 | 010/011 列与触发器；`softDelete` 在同一事务写 `auth_audit_logs` 快照。 | 静态已见，约束和回滚待实测。 |
| 全区域读取 | `readScope(..., 'reconciliation_dashboard')` 返回 ALL；其他模块按当前实现取区域或管理员范围。 | 需按最新业务口径对各客户级 API 逐一验收。 |

数据库不单独强制账号 ID 与区域名称一一映射；应用层在 `context()` 校验。部分旧 `recon.users/roles/user_roles` 保留于 001 历史结构，不能据此认定 V3 登录仍使用旧 IAM。010/011 的应用角色授权缺口会阻碍“真正落在 PostgreSQL”的运行验证。当前仅能判定代码设计落在 PostgreSQL，不能判定独立测试库已具备完整运行能力。
