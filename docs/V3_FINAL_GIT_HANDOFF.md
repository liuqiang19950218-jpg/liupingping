# V3 最终 Git 部署交接

本交接只授权 Git 集成与离线验证，8000 正式部署由 Hermes 后续执行。本次不部署 8011/8000，不连接生产数据库。

## 版本与业务边界

8011 已验收基线是 383 个文件的候选，sourceSha256 为 `fd5c912fbf65baa41417d678ff155d30fedef479efe0c8904ff68a47f678613a`，baseGitSha 为 `9eb3ab998346758c350b4fa2b9a04a022f31dc07`。Git 交付增加测试、CI、交接及字节保留配置后会有新的源码摘要；正式身份必须使用最终远端 main 的完整 SHA，不能继续冒用旧候选摘要。

第一轮横向布局、第二轮四项整改、PC/手机、15 账号及区域权限、盐城、全区域汇总与区域穿透、七类资料、SPD、发票粘贴图片批量识别、resolve/verify、历史数据保持验收版本。完整 OCR 与 Excel 发票导入保持取消状态。

`.gitattributes` 保留原始字节，防止 Windows/Linux 换行转换破坏候选和审批 SHA。`infra/postgres/v3-test/approved-migrations.json` 的批准哈希不得随意重算。历史 Git blob 的部分 LF 转为验收工作区的 CRLF，仅保留既有字节，不改变 SQL 语义。

## 运行依赖与配置

Git、Node.js 22 最新维护版本（至少 22.15）、npm、PostgreSQL 16，以及现有 Vinext/Cloudflare Worker 运行入口所需环境。容器发布另需 Docker/实际集群工具。离线构建需有与 package-lock 匹配、可审计的依赖缓存；不得依赖开发者未追踪的业务文件。

`.env.example` 为配置项索引，不是可直接运行的凭据。`DATABASE_URL` 由数据库管理员提供最小权限应用账号；迁移使用独立授权身份，应用账号不能兼任迁移管理员。附件服务使用共享的高熵 `ATTACHMENT_SERVICE_TOKEN`、私有 `ATTACHMENT_SERVICE_URL` 和持久化 `ATTACHMENT_STORAGE_ROOT`。凭据由授权保管人通过安全渠道交付，不能写入文档、命令行参数、Git、镜像或日志。运行时秘密保存在源码目录以外，按实际 Worker/容器入口注入；不要假设简单 env_file 就能覆盖所有 Worker 绑定。

初始化账号使用 `scripts/initialize-account-password.mjs`：明确 DATABASE_URL 与 RECON_ACCOUNT_ID 后从受保护 stdin 输入密码；15 个共享账号（14 个区域账号及 ADMIN）统一使用初始密码 `123456`、相同的 6 至 1024 位初始化校验及 scrypt 加盐哈希。脚本只初始化 password_hash IS NULL 的活动账号，拒绝覆盖既有密码；不强制首次登录改密，保留主动改密功能。不能重置现有 15 个账号，不得批量重跑初始化替代账号迁移。

## 迁移与数据保护

先核对 PG16、现有 schema_migrations、迁移顺序、数据库 ACL、触发器和逐文件批准哈希。001/004/005/006/007/008/010/011 与专用测试 012 的审批清单只证明相应文件的字节，不能作为生产运行许可。012 含专用测试库目标保护，不能用于生产。后续 013–016 必须结合现有数据库状态和独立审批评估；不得仅按文件名逐个执行全部 SQL。

008 会回填人工状态，不能对有业务状态的数据库盲目重跑。专用测试迁移 runner 固定测试目标和容器身份，不是通用生产迁移器。生产迁移由 Hermes 提交明确计划，确认前提、审批哈希与回退方案后执行；无法确认审批即阻断。

发布前需对 PG16 做完整备份（含角色/授权）并验证可恢复性；同一恢复点备份附件、运行配置、原镜像 ID、当前发布 manifest 与完整 Git SHA。备份在源码之外加密存储并异机保留，校验摘要，记录恢复演练结果。正式切换前停止或控制写入；若迁移发生，应用回退不能替代数据库恢复。恢复必须将数据库、附件及匹配应用版本作为一致集合处理，由授权运维实施。

## 构建与发布身份

从最终 main 的全新克隆安装、构建、测试，保留结果和跳过原因。然后在干净仓库运行（归档路径必须在仓库之外）：

```sh
node scripts/prepare-release.mjs --environment formal --release-id v3-r441-final --archive /outside/source/v3-r441-final.tgz
```

Windows 改用仓库之外的绝对路径。归档含 `.release/source-manifest.json`，它由 Git 对象生成。提取至空目录后 `npm ci`、`npm run build`，版本模块自动生成。校验 `/api/version` 中 sourceGitSha、sourceSha256、environment=formal、releaseStatus=released 和独立 releaseId。不能继承旧镜像 SOURCE_GIT_SHA/BUILD_SHA 等 marker；不能放宽源文件/额外文件校验。使用干净基础镜像或已审计的纯依赖镜像。

`Dockerfile`、`docker-compose.yml` 和 `scripts/deploy-production.ps1` 保留现有入口，但旧脚本包含历史 Wrangler 备份/集群假设，不足以自动保证当前 PG16/附件/权限配置；Hermes 必须按当前拓扑审核，不能直接执行 all。8011 专用配置/凭据/库/卷/网络不得复用于 8000，不从 8001 脚本推定 8011 路由。

## 验收与风险

本地/CI 合成测试不能替代真实 PG16 和真实账号验收。最终 Git 报告明确记录 PASS/FAIL/SKIP；Linux、Windows 必须等待远端完成并通过后才能合并。TypeScript 既有诊断单独记录，不能标为通过。候选与最终 main 的文件级比对、CI 链接和克隆结果位于交付方 outputs 报告。若仍有阻塞则不得正式部署。
