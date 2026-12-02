# 开发决策

## M0

- 后端统一使用 class-validator 和 NestJS ValidationPipe。请求日志只记路由模板、状态、耗时和服务端生成的请求 ID。
- PostgreSQL BIGINT 标识符使用十进制字符串交换，保留完整精度。金额保持整数分，处理规则随订单里程碑记录。
- 迁移保留设计 SQL 的原始内容，保存版本与 SHA-256 校验值。迁移在事务内执行并使用 PostgreSQL advisory lock 串行化。
- 种子仅在 development 或 test 环境运行，使用合成账号。字段使用 AES-256-GCM，等值索引使用独立密钥的 HMAC-SHA-256，种子密码使用 scrypt。
- 本地依赖端口绑定回环地址，使用专用端口避免与本机依赖冲突。默认按 Docker 镜像支持的平台运行 PostGIS，可通过环境变量覆盖。
- 用 Alpine 3.23 的签名软件包构建本地 MinIO 镜像。公共 MinIO 容器仓库未能提供可用的版本。详见 [Alpine MinIO](https://pkgs.alpinelinux.org/package/v3.23/community/aarch64/minio)。
