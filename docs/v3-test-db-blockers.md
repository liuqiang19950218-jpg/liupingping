# 当前阻塞项与下一阶段门槛

- `BLOCKED_DB_ISOLATION`：Windows 工作区无 `DATABASE_URL`、`V3_TEST_MIGRATION_DATABASE_URL`、`V3_TEST_APP_DATABASE_URL` 或 `RECON_TEST_SESSION_TOKEN`。服务器测试库地址是服务器本机 `127.0.0.1:15435`；Windows 尚无经核准的本地转发与连接凭据。没有连接生产、staging 或测试数据库。
- `MIGRATION_EXECUTION_NOT_APPROVED`：未读取测试库 `recon.schema_migrations`，也未核实角色 `quarterly_app`、默认权限、旧数据重复键和 010/011 的实际状态。静态审查指出授权缺口、011 重跑风险及 008 重跑覆盖风险；需先审定最小修复与执行顺序。
- `BLOCKED_TEST_ACCOUNT_INIT`：15 个账号种子是否已落库未知，密码未通过安全交互输入。新增脚本仅完成准备与语法检查，未运行。
- `BLOCKED_SESSION_TOKEN`：管理员真实测试 Session 尚未生成；不能用伪造令牌代替。
- `BLOCKED_REAL_PG_BEHAVIOR`：区域写入/跨区读取、软删除审计、多人最后保存者胜出、PC/手机刷新、批量转入回滚均待真实 PostgreSQL 与 API 验证。

下一步由 Hermes 对专用测试环境做只读迁移/角色/约束检查，确认连接方式和独立凭据交付渠道，审查最小权限修复与 011 幂等修复；批准后才能执行迁移、初始化账号与真实集成测试。本轮没有数据库写入、迁移、部署或 Git 提交。
