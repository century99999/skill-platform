# M10.5 安全检查与压力测试报告

检查日期：2026-12-11
适用提交基线：M10.4（`0d92f78`）及 M10.5 加固变更

## 1. 安全检查清单与发现修复

### 1.1 越权访问与跨账号隔离

| 检查范围       | 覆盖接口 / 场景                                                                                                             | 结论与测试文件                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 订单操作与查询 | `GET /orders/:id`、`POST /orders/:id/pay`、`cancel`、`accept`、`DELETE /orders/:id`、`GET /orders`（含 `user_id` 查询覆盖） | 通过，非订单参与方返回 403，查询强制按当前登录主体过滤（`apps/api/test/order-wallet.test.ts`）        |
| 钱包与提现     | `GET /me/wallet`、`GET /me/wallet/ledger`、`GET /me/withdrawals`、`POST /me/withdrawals`（含请求体注入他人 `user_id`）      | 通过，列表严格按登录主体隔离，提现扣减严格作用在发起人账户（`apps/api/test/order-wallet.test.ts`）    |
| 实名与资质     | `GET /identity/status`、`GET /identity/certifications`、`POST /identity/certifications`、`POST /identity/face/finish`       | 通过，外部用户无法查看或完成他人 `biz_token`，注入 `user_id` 无效（`apps/api/test/identity.test.ts`） |
| 需求预付单     | `GET /demands/:id/payment`、`POST /demands/:id/choose`、`close`                                                             | 通过，仅需求发布人可查看原待支付单或操作需求（`apps/api/test/demands.test.ts`）                       |

### 1.2 管理后台角色权限、登录锁定与二次验证（TOTP）

- **发现与加固**：原管理后台仅使用密码登录且缺少独立账号级锁定。M10.5 新增迁移 `0015_admin_totp.sql`、`apps/api/src/modules/admin/totp.ts` 与运维命令 `apps/api/src/admin-account.ts`，实现：
  - 后台管理员登录按 IP（15 分钟 20 次）和按账号（15 分钟 5 次）双重限流锁定，成功登录后仅回退当次计数而不清零并发失败记录。
  - 管理员账号支持 160 位 Base32 TOTP 密钥加密存储；登录验证时在数据库事务内原子更新 `last_totp_step`，同一 30 秒时间步不可重放。
  - `NODE_ENV=production` 下强制要求管理员配置 TOTP 且会话带 `mfa_verified_at`；前端登录表单已增加动态验证码输入框。
- **权限矩阵测试**：`apps/api/test/admin.test.ts` 逐接口覆盖 `super_admin`、`reviewer`、`finance`、`support` 四种角色的 200/403 边界，并验证普通用户 JWT 无法访问任何后台路由。

### 1.3 输入校验与边界条件

- **发现并修复**：代码审计发现原有正则 `/^\d{1,19}$/` 允许部分 19 位数字超过 PostgreSQL `BIGINT` 上限（`9223372036854775807`），导致触发数据库层错误而非 400 校验错误。已新增 `apps/api/src/common/entity-id.ts`（`@IsEntityId()`），统一校验正整数且 `<= 9223372036854775807n`，覆盖订单、需求、首页、用户、权益与分页游标 DTO。
- **测试覆盖**：`apps/api/test/order-wallet.test.ts` 验证 SQL 注入载荷（`0 OR 1=1`）、超出 `BIGINT` 上限的 ID（`9223372036854775808`）、负数金额/数量、超过安全整数范围的金额/数量、非法枚举值与 10000 字超长文本均被全局 `ValidationPipe` 拒绝返回 400。

### 1.4 支付回调安全

- 伪造签名、篡改金额、重复回调、并发回调与退款先于付款通知均已有自动化测试覆盖（`apps/api/test/order-wallet.test.ts`、`apps/api/test/wechat-pay.test.ts`、`apps/api/test/social-benefits.test.ts`），回调校验与账务写入保持幂等与数据库事务约束。

### 1.5 依赖漏洞与密钥泄漏扫描

- **生产依赖审计**：`pnpm audit --prod` 返回 `No known vulnerabilities found`。
- **仓库全历史密钥扫描**：`gitleaks detect --source .` 扫描全部 15 个提交（1.47 MB），无真实密钥泄漏。`.gitleaksignore` 仅豁免 8 条经核实的合成测试密码、本地示例占位符、Mock UUID 与后台路由键名。

### 1.6 移动端（Flutter App）安全核查

- **Token 日志**：排查 `apps/mobile/lib/` 全部源码，无 `print`、`debugPrint`、`LogInterceptor` 或打印 `Authorization` / `access_token` / `refresh_token` 的代码。
- **调试与 Mock 隔离**：`demoMode` 严格绑定 `kDebugMode && bool.fromEnvironment('MOCK_MODE')`，发布构建（`kReleaseMode`）自动关闭且未配置 HTTPS `API_ORIGIN` 时拒绝运行。
- **证书校验与传输安全**：未设置任何 `badCertificateCallback` 或自定义信任管理器；iOS `Info.plist` 仅开启 `NSAllowsLocalNetworking`（未开启 `NSAllowsArbitraryLoads`），Android 未开启 `usesCleartextTraffic` 且设置 `android:allowBackup="false"`。
- **令牌存储**：刷新令牌仅存 iOS Keychain / Android Keystore 加密存储（`flutter_secure_storage`），访问令牌仅保留在内存。

---

## 2. 压力测试结果与优化前后对比

压测脚本与运行说明位于 `loadtest/k6.js`、`loadtest/local-fixtures.mjs` 与 `loadtest/README.md`。本地压测使用独立隔离容器（PostgreSQL 16/PostGIS + Redis 7，`skill_platform_load`）和单节点 API 进程，保留完整校验、幂等与事务；压测后执行 `apps/api/dist/reconcile-ledger.js` 做全量对账。

### 2.1 优化措施

1. **数据库索引（迁移 `0016_read_path_indexes.sql`）**：
   - `idx_skills_online_user`：`skills (user_id, id DESC) WHERE status = 'online' AND deleted_at IS NULL`
   - `idx_users_active_city`：`users (city_code, id) WHERE status = 'active' AND role = 'user'`
   - `idx_skill_media_skill_sort`：`skill_media (skill_id, sort, id)`
   - `idx_banners_active_position`：`banners (position, start_at, end_at, sort, id)`
2. **读路径缓存与并发合并（`apps/api/src/modules/home/home.service.ts`）**：
   - 首页分类、首页 Banner 与匿名首页聚合 Feed 增加 5 秒短时内存缓存（有容量上限且异常自动淘汰）。
   - 匿名附近技能与技能详情增加并发单飞合并（in-flight coalescing），请求结束即清理，避免陈旧数据。
   - 技能详情并行查询主记录与 `skill_media`，减少一次串行数据库往返。
3. **连接池配置（`apps/api/src/common/database.ts`）**：默认连接池上限调整为 15（可通过 `DB_POOL_MAX` 覆盖），适配双实例部署。

### 2.2 前后对比（本地单节点 API）

| 场景                                 | 并发配置                       | 优化前                    | 优化后                                                   | 目标要求                   | 结论                   |
| ------------------------------------ | ------------------------------ | ------------------------- | -------------------------------------------------------- | -------------------------- | ---------------------- |
| 读接口（首页 + 附近技能 + 技能详情） | 500 VUs（1500 请求）           | P95 = 341ms，错误率 0.00% | avg = 34.51ms，P95 = 82.18ms，max = 82.6ms，错误率 0.00% | P95 < 300ms，错误率 < 0.1% | 达标（P95 降低 75.9%） |
| 下单 + 模拟支付                      | 50 VUs（150 请求）             | —                         | avg = 518.86ms，P95 = 712.6ms，错误率 0.00%              | P95 < 800ms，错误率 < 0.1% | 达标                   |
| 支付回调突发（单笔 10 并发重放）     | 20 VUs × 10 回调（240 checks） | —                         | 下单 P95 = 119.41ms，错误率 0.00%                        | 错误率 < 0.1%，零重复入账  | 达标                   |
| 需求并发选人竞争                     | 20 VUs（80 checks）            | —                         | 全部严格 1 次 200 + 1 次 409，错误率 0.00%               | 错误率 < 0.1%，无双选      | 达标                   |
| 压测后全量账务对账                   | `reconcile-ledger.js`          | 0 差异                    | `wallet_differences=0, order_differences=0`              | 必须零差异                 | 达标                   |

> 注：以上为本地单节点与 Mock 支付回调压测基线；腾讯云预发环境采购就绪后，需按 `loadtest/README.md` 在与生产同规格的双实例预发环境上复跑 500 并发读与写入压测。
