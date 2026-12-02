# 开发进度

## M0 · 项目骨架

- 已完成 pnpm 工作区和 Docker Compose，提供 PostgreSQL 16/PostGIS、Redis 7 与 MinIO。
- 空库成功执行原始设计 SQL，迁移与种子重复执行通过。种子包含 10 个分类、5 个城市、配置和 3 个开发账号。
- 已从真实数据库生成 49 张业务及迁移表的 Kysely 类型。
- NestJS 提供统一响应、错误、JWT 守卫和带请求 ID 的日志。完整启动命令通过，`/health`、`/api/docs` 和 MinIO 就绪检查均返回 HTTP 200。
- `pnpm lint` 和 `pnpm test` 通过（6 项）。M0 无待验收项。

## M1 · Account 和 Config

- 已完成账号与配置的 22 个接口，均列入 Swagger。增量迁移和 Kysely 类型生成通过。
- 验证码自动注册、短信限流、刷新并发轮换与吊销、注销前置检查和到期匿名化均通过集成测试。已核验 BullMQ 的每日注销调度。
- MinIO 临时凭证已实测可上传到授权目录，上传到同账号的其他目录返回 403。反馈联系方式已加密。
- 文档补充了第三方手机绑定、应用签名及上传约定。外部短信、OAuth、内容审核和风控使用 Mock。生产供应商和协议链接待配置。
- `pnpm lint` 和 `pnpm test` 通过（累计 18 项）。
