# 真实 Session 初始化与安全测试方案

在独立库完成迁移、授权和账号密码初始化后，以测试管理员密码调用真实 `loginAccount` 或登录 API，获得真实随机令牌；服务端数据库只存 SHA-256 令牌哈希。将令牌通过测试执行器的受保护环境变量 `RECON_TEST_SESSION_TOKEN` 传给需要它的脚本，不写入文件、命令行、日志或审计详情。先用 `readAuthContext` 验证管理员类型、有效期及未撤销状态，再运行测试；结束后调用真实撤销流程并清除执行器中的令牌。

测试矩阵：有效 Session 可读写；过期、主动撤销、管理员撤销、停用账号及密码修改后的旧 Session 均被拒绝；同一账号跨 PC/手机累计到 5、6、7 上限；并发登录同时竞争同一账号时只允许剩余名额个成功；撤销与业务写入并发时按事务锁顺序确定结果，撤销提交后的请求必须失败。每个场景检查 `auth_sessions`、`auth_login_attempts`、`auth_audit_logs` 及 API 响应。

测试使用真实 PostgreSQL 与生产认证服务，不用假 Session、手工拼造 `AuthContext` 或驱动替身。当前 `RECON_TEST_SESSION_TOKEN` 未生成，测试为 `BLOCKED_DB_ISOLATION`。
