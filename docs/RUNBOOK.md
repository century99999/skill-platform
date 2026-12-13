# 部署与日常运维

## 环境与访问

预发和生产各使用独立的 CLB 监听器、应用节点、PostgreSQL、Redis、域名和密钥。应用节点各运行 API、请求签名网关、后台静态站以及 Nginx。CLB 终止 HTTPS，访问私网 Nginx，健康检查使用 `GET /health/ready`。安全组只允许受信任的 CLB 后端来源连接节点的 Nginx 端口。API、网关、后台容器都通过 Docker 网络互联。

每台节点由运维创建 `/srv/skill-platform/staging` 或 `/srv/skill-platform/production`。各目录中的 `config.env` 在主机上配置，示例见 `deploy/config.env.example`。部署账号需能够使用 Docker 和写入该环境目录。主机须从受信任的 GHCR 登录读取镜像，并由主机密钥检查保护 SSH。配置和状态目录权限设为 0700，密钥环境文件设为 0600。

- `api.env` 提供数据库连接、Redis、生产供应商与环境密钥。
- `gateway.env` 只提供和 API 一致的 `REQUEST_SIGNING_SECRET`。Nginx 覆盖代理地址，网关按原始请求 URL 和报文签名，App 和后台无需携带签名密钥。
- `TRUSTED_CLB_CIDR` 使用真实 CLB 后端来源网段。禁止其他来源直达 Nginx 内网地址，关闭负载均衡日志中的查询串。
- 管理后台默认与 API 同域。不同域名时，将 `ADMIN_ORIGIN` 配为访问后台的真实 HTTPS Origin。

## 发布和回滚

首次推送到 `main` 时，默认只运行 CI。预发节点和部署密钥就绪后，在 GitHub 仓库的 Settings → Secrets and variables → Actions → Variables 中将仓库变量 `ENABLE_STAGING_DEPLOY` 设为 `true`。此后推送到 `main` 时，Release 工作流复用 CI，构建并推送 API 和后台镜像，再逐台更新预发。

正式放版前推送 `v*` 标签，等标签的 CI 和镜像构建通过，在 Release 工作流填该标签发起正式部署。标签构建和手动生产部署独立于预发开关。GitHub 的 `production` 环境由负责人配置独立审核人和受保护分支。上线前用测试标签验证工作流会等待人工审批。

镜像部署以 GHCR 摘要为准。每台机器拉取镜像，执行数据库迁移，再替换容器并等待健康检查。迁移包含数据库级互斥锁。当前镜像与上一组健康镜像记录在节点 `state/current.env` 和 `state/previous.env`。一台节点出错时，部署脚本恢复该节点，滚动脚本回滚已更新的其他节点。第一次上线失败时应先从 CLB 摘除该节点，再修复配置。

要在节点上回退镜像，进入该环境目录后执行：

```bash
bash deploy/release.sh ./config.env ./state rollback
```

检查 `/health/ready`、后台登录和订单查询后，查看 CLB 的健康后端。数据库迁移采用向前兼容方式发布。回滚镜像时继续保留已执行的增量迁移。数据库恢复使用下节的独立目标和切换流程。

## 备份及恢复

启用腾讯云 PostgreSQL 自动备份与时间点恢复。定期用 PostgreSQL 16 客户端生成另存的逻辑备份和 SHA-256 文件，并将两者保存到加密的受控备份存储。操作员使用环境密钥管理注入 `BACKUP_DATABASE_URL`，不要将连接密码复制到工单或终端历史。

```bash
bash deploy/backup.sh /secure-backups/skill-platform-YYYYMMDD.dump
```

恢复演练时，新建 `staging_restore_...` 数据库，使用独立服务账号，设置 `RESTORE_DATABASE_URL`。恢复脚本检查校验和与目标空库，单事务导入并输出 PostGIS 和业务记录数。复验钱包、订单、平台流水对账和交易记录后记录恢复耗时。生产故障需恢复时，先暂停写流量，在隔离实例完成同样验证，再按变更审批切换应用数据库连接。

```bash
bash deploy/restore.sh /secure-backups/skill-platform-YYYYMMDD.dump
```

本机模拟演练可用 `bash deploy/local-drill.sh LOCAL_API_IMAGE LOCAL_ADMIN_IMAGE`。脚本创建独立的容器网络和临时数据库，验证失败镜像的回滚及真实备份恢复。

## 追踪请求及处理资金差异

节点上的容器日志可用以下命令查看：

```bash
docker compose --env-file ./config.env --env-file ./state/current.env \
  -f deploy/docker-compose.prod.yml logs --since=30m api nginx gateway
```

按 API 活动中的 `request_id` 和该渠道使用的商户订单号追踪。财务从「资金对账」查差异、外部操作和渠道账单。采集端从私网抓取 API 容器的 `/metrics` 并带 `METRICS_TOKEN`。报表日志记录差异数和渠道名称。

- **补单**。在对应商户后台查交易状态、订单号和金额。让渠道重新投递原始已签名通知。若本地记录缺失、金额不同或商户号不匹配，保留差异交财务与运维核对。通过正式回调重放或渠道支持处理，保留工单、渠道流水号和后台日志。
- **退款**。正常订单走现有订单取消或纠纷仲裁。已关闭订单收到真实付款时，系统记录原付款并排队原路退款。资金状态以渠道确认和本地退款流水为准。
- **分账或退款重试**。在财务页处理手工队列。核实渠道订单状态、收款方、分账额度或资金余额后，点击同一编号的重试。已成功的操作会按原渠道编号识别。需在商户后台处理的异常保留凭证并纳入次日核对。
- **回调失败**。检查相同时间段的状态码、回调配置、公钥 ID、时钟和商户金额。修正后从渠道控制台重推。验签文件、解密密钥和完整回调只保存在有权访问的密钥系统或渠道控制台。

## 密钥轮换

每套环境独立轮换。微信公钥和平台证书轮换时先加入新旧的验签材料，再逐台更新，确认旧回调窗口结束后删除旧值。API 与签名网关成对部署，更新同一节点的两个密钥文件后重启该节点的服务。指标凭证、生效域名、Apple 报表和第三方 API 凭证均需与调用端协同轮换。

JWT 及字段加密密钥更换影响已有会话和数据。字段加密或索引密钥需先执行验证过的重加密或重索引迁移，保留受控回退材料，并在预发恢复样本数据验证。正式切换在计划的变更窗口执行。

监控平台可加载 `deploy/monitoring/alerts.yml`。API 指标由内网采集，磁盘与 PostgreSQL 连接规则分别依赖 Node Exporter 和 PostgreSQL Exporter。配置各环境的 Alertmanager 目标后，用测试告警确认值班渠道能收到。阈值按预发压测情况复核。

## 管理员双因素认证

应用迁移 `0015_admin_totp.sql` 后，在受控运维终端按角色开通独立账号。每位管理员使用独立随机种子。命令从标准输入读取两行，第一行是 16–128 字符的密码，第二行是 32 字符的无填充 Base32 种子。通过已授权的密钥管理工具把两行通过 stdin 管道传给下列命令。确认终端禁用了命令回显或 shell tracing。

```sh
node dist/admin-account.js create reviewer-01 reviewer
node dist/admin-account.js rotate reviewer-01
```

登录使用认证器中的六位 TOTP，周期 30 秒，算法 SHA-1。换发密码或种子时运行 `rotate`，现有会话将立即吊销。生产每个管理会话必须完成双因素验证。旧会话升级后需要重新登录。保持节点 NTP 同步。登录失败达到账号窗口限制后等待 15 分钟，并检查 IP 窗口及其余登录记录。开发种子账号仅用于专用开发及测试数据库。
