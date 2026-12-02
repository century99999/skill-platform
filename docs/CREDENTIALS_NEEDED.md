# 上线配置与凭证需求

预发和生产分别准备配置及凭证。配置名称可提交到仓库，实际密钥和证书由负责人存入环境密钥管理或 GitHub Environment secrets。

| 需要的配置                          | 申请或生成位置                      | 注入位置                                                                                | 提供人     |
| ----------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------- | ---------- |
| GitHub 仓库与生产部署审核人         | 项目 GitHub 组织                    | 仓库远端，GitHub Environments                                                           | 项目负责人 |
| PostgreSQL 16/PostGIS 与 Redis 连接 | 腾讯云数据库控制台                  | `DATABASE_URL`、`REDIS_URL`                                                             | 运维负责人 |
| 正式后台 HTTPS 域名与代理层数       | DNS、负载均衡及反向代理配置         | `ADMIN_ORIGIN`、`TRUST_PROXY_HOPS`                                                      | 运维负责人 |
| JWT 和字段加密、索引及请求签名密钥  | 用密码学安全随机数生成，各环境独立  | `JWT_ACCESS_SECRET`、`FIELD_ENCRYPTION_KEY`、`FIELD_HASH_KEY`、`REQUEST_SIGNING_SECRET` | 运维负责人 |
| Prometheus 抓取凭证                 | 用密码学安全随机数生成              | `METRICS_TOKEN` 和 Prometheus Bearer 配置                                               | 运维负责人 |
| 错误追踪 DSN                        | Sentry 或支持 Sentry 协议的服务项目 | `SENTRY_DSN`，留空时关闭                                                                | 运维负责人 |

字段加密、索引、请求签名密钥各使用 32 字节随机值以十六进制编码。JWT 和指标凭证需至少 32 字节。
