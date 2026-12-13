# 上线检查清单（M10.7）

生成日期：2026-12-11，移动端复核更新于 2026-12-13
关联文档：[开发进度](PROGRESS.md) · [安全检查与压测报告](SECURITY_REVIEW.md) · [运维手册](RUNBOOK.md) · [配置与凭证清单](CREDENTIALS_NEEDED.md) · [应用商店提审说明](APP_REVIEW_NOTES.md)

> 勾选规则：仅对**已完成实测且有可复核证据**的工程准备项勾选 `[x]`；依赖真实云资源、商户凭证、预发 3 天观察期或应用商店账号的项保留 `[ ]`，由对应负责人在正式发版前逐项完成并签核。

---

## 1. CI、生产启动自检与无 Mock 配置

- [x] **本地质量门禁全绿（代码与镜像）**
  - 验证方式：运行 `pnpm format:check && pnpm lint && pnpm --filter @skill-platform/admin build && pnpm test && pnpm audit --prod && gitleaks detect --source .`，移动端运行 `flutter analyze && flutter test`。
  - 12 月 13 日隔离库复测通过 129 项后端测试、管理端生产构建、lint、格式与 Flutter 分析。Flutter 默认与 Mock 各通过 39 项，另启用 M8_SMOKE 后 40 项全部通过。审计、密钥扫描和镜像结果沿用前次记录，本分支发布前应复核。
- [x] **演示资料隔离的本地验证**。生产启动拒绝演示配置和带标记的账号库。未签名 iOS Release 在误传 MOCK_MODE=true 时仍通过 `python3 tool/check_release.py build/ios/iphoneos/Runner.app`。夹带种子电话、名称、服务文案或改名图集的四个测试包均被拒绝。
- [ ] **复核本分支 GitHub Actions 的 Android Release 检查**。测试签名仅作构建检查。本机缺 Android SDK 和 Java，未生成 APK。发布前对签名 AAB、IPA 也执行相同扫描。
- [ ] **GitHub 托管 CI 全绿与生产环境非 Mock 校验**
  - 验证方式：对本分支推送并提 PR 后，确认 `.github/workflows/ci.yml`（Node 22/24 矩阵 + Admin + Flutter）全绿；在预发与生产容器启动后核对 `/health/ready` 返回 200、`/dev/*` 返回 404，且 `STORAGE_PROVIDER`、`SMS_PROVIDER`、`CONTENT_AUDIT_PROVIDER`、`FACE_VERIFY_PROVIDER`、`MAP_PROVIDER`、`IM_PROVIDER`、`PUSH_PROVIDER`、`PAYMENT_PROVIDER`、`APPLE_IAP_PROVIDER`、`OAUTH_PROVIDER` 均不为 `mock`。
  - 责任人：运维及项目负责人。

## 2. 真实第三方服务沙箱与真实小额支付闭环

- [x] **客户端接入与离线回归**。覆盖腾讯票据换票及幂等、微信和 Apple 首次绑定与再次登录及取消、支付状态轮询、数字商品去重、StoreKit 补报、协议离线回退和登录临时失败恢复。
- [ ] **待凭证实测**。腾讯验证码真票据、微信 Universal Link 和 Android 签名回跳、Apple nonce 与绑定、双端收银台及延迟通知、StoreKit 2 沙箱商品与中断重启、腾讯 IM 图片及未读和拉黑。逐项证据记入 [PROGRESS.md](PROGRESS.md)。
- [x] **聊天方案确认**。项目负责人已确认使用腾讯 Chat SDK 简化版。双设备图片、未读和拉黑仍需在真机验收。

- [x] **10 类第三方服务真实适配器与录制报文单元测试完成**
  - 验证方式：运行 `apps/api/test/tencent-storage.test.ts`、`tencent-services.test.ts`、`tencent-im-push.test.ts`、`wechat-pay.test.ts`、`live-provider-accounts.test.ts`、`social-benefits.test.ts`（涵盖重复回调、乱序回调、金额篡改、验签失败与分账/退款重试）。
- [ ] **各真实服务凭证实测通过（COS / 短信 / 天御 / 慧眼 / 地图 / IM / 极光 / 微信支付宝 / Apple IAP / OAuth）**
  - 验证方式：按 [CREDENTIALS_NEEDED.md](CREDENTIALS_NEEDED.md) 注入各供应商凭证后逐项在预发环境完成真机与接口验收，并记录验收单号。
- [ ] **微信支付 & 支付宝完成至少一笔真实小额全流程（下单 → 分账 → 退款）**
  - 验证方式：在预发或生产白名单账号下使用真实小额金额完成支付、确认完单触发分账、核对达人实际到账与平台抽成留存，再发起一笔小额退款验证原路退回与账务流水一致。
  - 责任人：项目负责人、财务及运维负责人。

## 3. 每日对账连续 3 天零差异

- [x] **对账引擎、异常队列与后台展示就绪**
  - 验证方式：已交付 `channel-reconciliation.ts`、`channel-statements.ts`、`reconcile-ledger.ts` 与后台「财务 → 对账」页面；压测后执行 `node apps/api/dist/reconcile-ledger.js` 返回 `{"wallet_differences":0,"order_differences":0}`。
- [ ] **预发环境每日对账任务连续 3 天零差异**
  - 验证方式：接入微信/支付宝/Apple 真实日报后，在预发环境连续 3 个自然日核对定时对账任务产出，确认 `skill_channel_reconciliation_differences == 0` 且 `reconcile-ledger.js` 返回零差异。
  - 责任人：财务及运维负责人。

## 4. 部署演练、回滚、备份恢复与运维手册

- [x] **本地隔离生产 Compose 部署、手动回滚、健康检查自动回滚与备份恢复演练通过**
  - 验证方式：按 `deploy/local-drill.sh` 完成镜像上线、代理验签、手动回滚、故障镜像自动回滚，以及 `deploy/backup.sh` + SHA-256 校验 + `deploy/restore.sh` 单事务恢复至新建空库；[RUNBOOK.md](RUNBOOK.md) 已覆盖部署、回滚、查日志、补单/退款、回调失败处理与密钥轮换。
- [ ] **腾讯云预发环境真实节点部署、回滚与备份恢复演练**
  - 验证方式：采购并配置 CLB + 2 台 CVM + PostgreSQL 16/PostGIS + Redis 后，通过 `.github/workflows/deploy.yml` 合并 `main` 自动部署预发，并在预发库完成一次真实备份恢复演练，确认生产环境 `v*` 标签发布需人工审批（Required reviewers）。
  - 责任人：运维负责人。

## 5. 安全检查与压力测试

- [x] **安全检查问题清零与本地 k6 压测达标**
  - 验证方式：见 [SECURITY_REVIEW.md](SECURITY_REVIEW.md)。已修复 19 位 ID 超出 `BIGINT` 上限问题并补齐后台 TOTP 与角色权限矩阵测试；本地 500 并发读 P95 = 82.18ms（< 300ms）、50 并发下单 P95 = 712.6ms（< 800ms）、错误率 0.00%、对账零差异。
- [ ] **同规格腾讯云预发环境压测复核**
  - 验证方式：按 `loadtest/README.md` 设置 `BASE_URL` 与 `STAGING_BASE_URL` 在同规格双节点预发环境执行 k6 压测，验证读 P95 < 300ms、下单 P95 < 800ms、500 并发错误率 < 0.1%，且压测后对账零差异。
  - 责任人：运维及后端负责人。

## 6. 监控与报警规则

- [x] **Prometheus 指标采集端点与 7 项核心报警规则已定义**
  - 验证方式：API 暴露 `/metrics`（内网 + Bearer 凭证保护），`deploy/monitoring/alerts.yml` 已定义错误率（`SkillApiErrorRate`）、接口延迟（`SkillApiLatency`）、支付回调失败（`SkillPaymentCallbackFailures`）、对账差异（`SkillChannelReconciliationDifference`）、队列积压（`SkillQueueBacklog`）、磁盘空间（`SkillNodeDiskSpace`）与数据库连接数（`SkillDatabaseConnections`）规则。
- [ ] **正式监控平台加载规则并完成告警渠道演练**
  - 验证方式：将 `deploy/monitoring/alerts.yml` 导入 Prometheus / Alertmanager（或腾讯云监控），配置 `SENTRY_DSN`（服务端与移动端），并触发一次测试告警确认值班群/短信/电话可达。
  - 责任人：运维负责人。

## 7. 正式协议链接与合规文案

- [x] **后端协议配置接口与 App 内隐私清单页面已就绪**
  - 验证方式：`GET /api/v1/agreements/:type` 支持 `user`、`privacy`、`expert`、`coin` 四类协议；同意前只读离线摘要，同意后在 App 内打开服务端 HTTPS 地址，加载失败可重试。App 内提供首次隐私政策与 18+ 提示弹窗、《个人信息收集清单》与《第三方 SDK 共享清单》。
- [ ] **四份正式协议 HTTPS 链接配置到生产库**
  - 验证方式：将法务定稿的用户协议、隐私政策、达人服务协议、虚拟币规则正式 HTTPS URL 写入生产库 `app_configs.agreements`，逐一在浏览器和 App 中打开验证返回 HTTP 200 且内容无占位文字。
  - 责任人：法务及运营负责人。

## 8. 生产管理员安全与零种子账号

- [x] **管理员 TOTP 强制校验与无种子运维创建脚本就绪**
  - 验证方式：生产模式下 `AdminGuard` 与 `AdminAuthService` 强制校验 `totp_secret_enc` 和 `mfa_verified_at`；已提供 `node apps/api/dist/admin-account.js create|rotate` 运维命令（见 [RUNBOOK.md](RUNBOOK.md)），开发种子脚本 `db/seeds/0001_development.sql` 禁止在生产执行。
- [ ] **生产库核查：全部管理员已开启 TOTP 且开发种子账号不存在**
  - 验证方式：在生产数据库执行查询确认：
    1. `SELECT count(*) FROM development_accounts;` 必须为 0。先应用迁移 0017 和 0018。
    2. `SELECT username, role, totp_secret_enc IS NOT NULL AS has_totp FROM admin_accounts;` 全部为 `true`；
    3. `SELECT count(*) FROM admin_accounts WHERE username IN ('admin', 'reviewer', 'finance', 'support');`（默认种子管理员）与开发种子手机号账号计数均为 `0`。
  - 责任人：运维及安全负责人。

## 9. App 双端提审材料与打包

- [x] **iOS 隐私清单、权限文案、模拟器全流程（含注销）与无证书 Archive 验证通过**
  - 验证方式：2026-12-11 在 iPhone 18 Pro（iOS 27.2）通过完整端到端验收（`o_aebe97caebfb4a228cea95caedc2541b`），`xcodebuild archive` 生成 `Runner.app` 通过 `-validate-for-store` 与 `plutil -lint`；审核说明与素材清单见 [APP_REVIEW_NOTES.md](APP_REVIEW_NOTES.md)。
- [ ] **iOS 正式签名包上传 App Store Connect（含正式图标/启动图/截图/审核白名单账号）**
  - 验证方式：替换正式 Bundle ID、视觉素材与 Apple Distribution 证书，执行 `flutter build ipa --release` 上传 TestFlight 与 App Store Connect 并填写审核备注。
- [ ] **Android 多渠道签名发布包与模拟器/真机全流程验收**
  - 验证方式：在配置好 Android SDK 与发布 Keystore（严禁入库）的构建机上运行 `integration_test/order_lifecycle_test.dart` 完成 Android 模拟器验收，并构建 `huawei`、`xiaomi`、`oppo`、`vivo`、`yingyongbao` 五大渠道发布包后按各市场要求提交（含软著与 APP ICP 备案）。
  - 责任人：移动端及项目负责人。

---

## 上线放行签核

| 角色              | 检查重点                                            | 签核人 | 日期 |
| ----------------- | --------------------------------------------------- | ------ | ---- |
| 后端 / 安全负责人 | CI、安全报告、TOTP、无 Mock/种子、对账零差异        |        |      |
| 运维负责人        | 云资源、滚动发布、回滚、备份恢复、监控报警          |        |      |
| 移动端负责人      | iOS IPA / Android 多渠道签名包、隐私合规与提审      |        |      |
| 财务负责人        | 真实小额支付 → 分账 → 退款闭环、连续 3 天对账零差异 |        |      |
| 项目负责人        | 协议链接、软著/ICP 备案、最终放行决定               |        |      |
