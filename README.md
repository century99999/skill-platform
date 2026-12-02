# 技能服务平台

线下技能服务交易平台。后端位于 `apps/api`，管理后台和 Flutter 项目按开发里程碑加入。

## 本地启动

准备 Node.js 22.12 或更新的 22.x 版本、pnpm 10.34.5 和正在运行的 Docker Desktop。首次运行时在仓库根目录执行这一条命令：

```sh
(test -f .env || cp .env.example .env) && docker compose up -d && pnpm i && pnpm db:migrate && pnpm db:seed && pnpm dev
```

- 健康检查 <http://127.0.0.1:3000/health>
- OpenAPI 文档 <http://127.0.0.1:3000/api/docs>
- MinIO 控制台 <http://127.0.0.1:59001>
- 运行检查 `pnpm lint && pnpm test`
- 新增迁移后执行 `pnpm db:migrate && pnpm db:types`，提交生成的 Kysely 类型。

种子账号使用仅限本地开发的合成号码：

| 角色     | 手机号      |
| -------- | ----------- |
| 普通用户 | 19900000001 |
| 实名达人 | 19900000002 |
| 管理员   | 19900000003 |

三个账号的开发密码均为 `LocalDemoOnly123!`。登录接口按里程碑开放。开发配置只用于本机，部署时独立配置密钥及服务凭证。

提交遵循 Conventional Commits。见 [接口设计](docs/API.md)、[开发决策](docs/DECISIONS.md)和[开发进度](docs/PROGRESS.md)。
