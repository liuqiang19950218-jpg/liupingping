# 季度对账系统 V3

R4.4.1 两轮验收成果的源码仓库。当前业务权威数据为 PostgreSQL，认证为独立的 15 个账号；全区域只读展示与区域明细穿透执行各自的权限契约。

## 安装与验证

使用 Git、Node.js 22 最新维护版本（至少 22.15，测试使用 `node:module.registerHooks`）及随附 npm。Windows 使用 PowerShell；Linux 构建需常规 Node/Chromium 系统依赖。

```sh
npm ci
npx playwright install chromium
npm run build
npm run lint
node --test tests/*.test.mjs
npm test
npx tsc --noEmit --pretty false
```

Linux CI 使用 `npx playwright install --with-deps chromium`。完整测试包括真实浏览器与合成 API 夹具；未配置专用测试数据库时数据库集成项明确 SKIP。TypeScript 有既有诊断，必须记录诊断数量与差异，不得宣称全绿。`npm run dev` 启动本地开发；`npm start` 需要先构建。

配置与正式交接以 [V3 部署交接](docs/V3_FINAL_GIT_HANDOFF.md) 为准。旧 `PROJECT_LOGIC.md` 和架构文档保留历史记录，其中浏览器业务存储、无登录或不设测试环境的描述不代表当前 V3 契约。

## 发布源码与运行文件

`.env.example` 仅包含空占位符。真实配置由授权运维从密钥管理系统或现有安全保管位置取得。不要把配置复制进源码归档。`npm ci` 重建 node_modules，`npm run build` 重建 dist、构建版本模块及 Wrangler 缓存；它们不入 Git。

正式交付必须使用干净 Git 提交生成的归档，参见 [版本身份](docs/VERSION_METADATA.md) 和 [发布政策](docs/GIT_RELEASE_POLICY.md)。8011 与 8000 的数据库、容器、存储卷、网络、凭据和发布编号必须隔离。本仓库的旧部署脚本不能替代 Hermes 对当前正式拓扑的审核。

## 历史发票数据

参见 [历史发票 PostgreSQL 统一与受控导入](docs/HISTORICAL_LEDGER_POSTGRES.md)。运行时及日常核对仅查询 PG；原始索引不得进入公开 Git 发布树、静态产物或镜像。017 为待审阅迁移，本轮未正式执行。
