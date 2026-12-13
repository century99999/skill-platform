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

## 腾讯云 COS、短信和天御

| 需要的配置                                     | 申请或设置位置                                                                                      | 注入位置                                                                                                                        | 提供人     |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| CAM 子账号 API 凭证                            | 腾讯云访问管理。分别授权本表所列 API 和指定桶目录                                                   | `TENCENT_CLOUD_SECRET_ID`、`TENCENT_CLOUD_SECRET_KEY`                                                                           | 运维负责人 |
| COS 两个同地域存储桶，包含 APPID               | COS 控制台。公开素材桶允许匿名读，资质桶设为私有读写并开启阻止公有访问。仅按需给客户端配置 PUT CORS | `COS_REGION`、`COS_PUBLIC_BUCKET`、`COS_PRIVATE_BUCKET`，启用 `STORAGE_PROVIDER=cloud`                                          | 运维负责人 |
| 国内验证码短信应用、签名及一个验证码占位的模板 | 腾讯云短信控制台。实名认证后申请应用、签名和模板，准备一支测试手机号                                | `TENCENT_SMS_REGION`、`TENCENT_SMS_SDK_APP_ID`、`TENCENT_SMS_SIGN_NAME`、`TENCENT_SMS_TEMPLATE_ID`，启用 `SMS_PROVIDER=tencent` | 项目负责人 |
| 天御文本和图片审核及策略                       | 腾讯云内容安全控制台。启用 TMS 和 IMS，可配置各自审核策略。准备无个人资料的测试素材                 | `TENCENT_MODERATION_REGION`、`TENCENT_TMS_BIZ_TYPE`、`TENCENT_IMS_BIZ_TYPE`，启用 `CONTENT_AUDIT_PROVIDER=tencent`              | 项目负责人 |

COS 子账号需能调用 STS `GetFederationToken`，并对所配存储桶的 `uploads/` 目录具备必要的 PUT 与 HEAD/GET 权限。私有桶启用阻止公有访问后，验收同目录 PUT、跨目录 PUT 拒绝、匿名 GET 拒绝、签名 GET 在到期前可用及到期后失效。[COS 授权策略](https://cloud.tencent.com/document/product/436/31923)

## 腾讯慧眼与位置服务

| 需要的配置                  | 申请或设置位置                                                                              | 注入位置                                                                                                                                                                                                | 提供人           |
| --------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 慧眼人脸核身 H5 流程 RuleId | 慧眼控制台申请普通实名活体一比一流程，启用取最佳帧。配置正式 API 回跳地址和测试人员         | `TENCENT_FACE_RULE_ID`、`TENCENT_FACE_REDIRECT_URL`（HTTPS，路径以 `/identity/face/redirect` 结尾）、`FACE_CALLBACK_SECRET`（独立 32 字节随机密钥，64 位十六进制），启用 `FACE_VERIFY_PROVIDER=tencent` | 项目及运维负责人 |
| 慧眼照片私有存储及保留期    | COS 私有桶。在 `identity/` 设按获批保留期自动删除的生命周期规则，CAM 子账号仅需可写入该前缀 | 复用 `COS_PRIVATE_BUCKET` 和 CAM 配置                                                                                                                                                                   | 运维及合规负责人 |
| 地图驾车路线 WebService Key | 腾讯位置服务控制台开通路线规划，为密钥配置服务端出网 IP 白名单                              | `TENCENT_MAP_API_KEY`，启用 `MAP_PROVIDER=tencent`                                                                                                                                                      | 运维负责人       |

## 腾讯云即时通信 IM

| 需要的配置                                | 申请或设置位置                                                                                                                | 注入位置                                                                                                   | 提供人           |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------- |
| IM SDKAppID、UserSig 密钥和回调鉴权 Token | 腾讯云 IM 控制台开通支持单聊发送前回调的套餐。配置 HTTPS 回调 `/api/v1/im/tencent/callback`，开启鉴权并启用发单聊消息之前回调 | `TENCENT_IM_SDK_APP_ID`、`TENCENT_IM_SIGNING_KEY`、`TENCENT_IM_CALLBACK_TOKEN`，启用 `IM_PROVIDER=tencent` | 项目及运维负责人 |

启用应用级回调失败时禁止发言，只开放单聊文本。按项目连接测试应用后验证拉黑和陌生消息拒发。代理访问日志应省略回调 URL 查询参数。[腾讯云回调配置](https://cloud.tencent.com/document/product/269/32431)

## 极光推送

| 需要的配置                                          | 申请或设置位置                                                                                                                                           | 注入位置                                                                                                                        | 提供人           |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 极光 AppKey、Master Secret、APNs 环境及值班设备别名 | 极光控制台创建独立预发和生产应用。为 iOS 上传对应 APNs 凭证，为 Android 配置华为、小米、OPPO、vivo、荣耀厂商通道。开通厂商优先的推送套餐及需要的消息分类 | `JPUSH_APP_KEY`、`JPUSH_MASTER_SECRET`、`JPUSH_APNS_PRODUCTION`、`JPUSH_SUPPORT_ALIASES`（逗号分隔），启用 `PUSH_PROVIDER=real` | 项目及运维负责人 |

在 IM 应用增开「发单聊消息之后」回调，与发消息前共用同一回调地址。测试收件设备需分别启用通知、绑定各自账号别名，并使用真机核对厂商通道及 APNs 到达情况。[极光推送接口](https://docs.jiguang.cn/jpush/server/push/rest_api_v3_push)

## 微信支付及支付宝

| 需要的配置                                                 | 申请或设置位置                                                                                                                                  | 注入位置                                                                                                                                                                      | 提供人                 |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 微信开放平台 AppID、直连商户、App 支付、订单分账及退款能力 | 微信开放平台和微信支付商户平台。申请的分账比例须覆盖实际达人所得比例，再按 AppID 绑定商户                                                       | `WECHAT_PAY_APP_ID`、`WECHAT_PAY_MERCHANT_ID`、`WECHAT_PAY_NOTIFY_URL`。回调路径 `/api/v1/payments/wechat/notify`                                                             | 项目负责人及财务       |
| 微信商户 API v3 与验签材料                                 | 微信商户平台 API 安全。商户证书序列号和私钥配套，API v3 密钥为 32 字节。公钥配置为公钥 ID 或平台证书序列号到 PEM 的 JSON 对象，轮换期间保留两把 | `WECHAT_PAY_MERCHANT_SERIAL`、`WECHAT_PAY_PRIVATE_KEY`、`WECHAT_PAY_API_V3_KEY`、`WECHAT_PAY_PLATFORM_KEYS`                                                                   | 运维负责人             |
| 支付宝 App 支付、交易分账冻结、退款及对账能力              | 支付宝开放平台。核对签约收款人 PID、分账比例及生产与沙箱环境边界                                                                                | `ALIPAY_APP_ID`、`ALIPAY_SELLER_ID`、`ALIPAY_PRIVATE_KEY`、`ALIPAY_PLATFORM_PUBLIC_KEY`、`ALIPAY_ENVIRONMENT`、`ALIPAY_NOTIFY_URL`。回调路径 `/api/v1/payments/alipay/notify` | 项目负责人、财务及运维 |
| 每个达人的已绑定分账接收方                                 | 微信或支付宝商户平台依协议建立分账关系。在测试环境用对应接收方做小额验证                                                                        | 数据库 `merchant_recipients` 的账号字段使用既有加密格式                                                                                                                       | 财务及运维             |

微信直连普通商户默认分账比例上限通常为 30%，上线前须确认账号实际获批比例、交易费影响及首发使用的单笔范围。本项目的达人分配比例可能高于默认上限。达到上限时保留人工处理状态，并继续追踪渠道款项。[微信支付分账产品介绍](https://pay.wechatpay.cn/doc/v3/merchant/4012067962)

## Apple 内购、第三方登录及验证码

| 需要的配置                                            | 申请或设置位置                                                                                                                                                 | 注入位置                                                                                                                                                                        | 提供人           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Apple App Store Server API、App ID、IAP 商品及通知 V2 | App Store Connect。为沙箱和生产分别设置通知 URL 的 `/api/v1/iap/apple/notify`，向 [Apple PKI](https://www.apple.com/certificateauthority/) 获取官方 DER 根证书 | `APPLE_IAP_ENVIRONMENT`、`APPLE_IAP_BUNDLE_ID`、`APPLE_IAP_APPLE_ID`、`APPLE_IAP_ROOT_CERTIFICATES`、`APPLE_IAP_API_KEY_ID`、`APPLE_IAP_ISSUER_ID`、`APPLE_IAP_API_PRIVATE_KEY` | 项目及运维负责人 |
| App Store Connect 日报权限                            | 为财务和开发准备只用于 API 下载报告的受限密钥及 Vendor Number                                                                                                  | `APPLE_REPORTS_ISSUER_ID`、`APPLE_REPORTS_KEY_ID`、`APPLE_REPORTS_PRIVATE_KEY`、`APPLE_REPORTS_VENDOR_NUMBER`                                                                   | 财务及运维负责人 |
| Apple 登录应用标识                                    | Apple Developer 后台为 Bundle ID 启用 Sign in with Apple，审核前配置正式能力                                                                                   | `APPLE_LOGIN_AUDIENCES`，多个已授权客户端 ID 用逗号分隔                                                                                                                         | 移动端负责人     |
| 微信登录应用                                          | 微信开放平台申请移动应用登录并取得可用于关联账号的 unionid                                                                                                     | `WECHAT_LOGIN_APP_ID`、`WECHAT_LOGIN_APP_SECRET`                                                                                                                                | 项目负责人       |
| 腾讯云移动验证码应用                                  | 腾讯验证码控制台开通 Web/APP 验证码，授权 CAM 调用票据核查接口                                                                                                 | `TENCENT_CAPTCHA_APP_ID`、`TENCENT_CAPTCHA_APP_SECRET`，复用 CAM 配置                                                                                                           | 项目及运维负责人 |

App Store Sales and Trends 日报只有 SKU 汇总，逐笔交易和退款以 Apple Server API 和已验签通知为依据。凭证启用后需完成两套环境的交易、续订和退款测试。[Apple 汇总日报格式](https://developer.apple.com/help/app-store-connect/reference/reporting/summary-sales-report/)

Android 清单的极光包名取自应用 ID，渠道与客户端 setup 一致。构建可注入公开的 `JPUSH_APP_KEY`，未配置时留空，由客户端在用户授权推送后使用服务端返回的 AppKey。仅服务端保存 Master Secret。

Android 厂商构建可通过 `JPUSH_ANDROID_VENDORS` 指定要打入的厂商 SDK。小米使用 `XIAOMI_APPID`、`XIAOMI_APPKEY`，vivo 使用 `VIVO_APPID`、`VIVO_APPKEY`，OPPO 使用 `OPPO_APPID`、`OPPO_APPKEY`、`OPPO_APPSECRET`、`OPPO_PUSH_AAR`，荣耀使用 `HONOR_APPID`、`HONOR_PUSH_AAR`。华为使用应用对应的 `android/app/agconnect-services.json`。移动端负责人从厂商控制台申请，构建时注入，真机验收所选通道。[极光厂商集成指南](https://docs.jiguang.cn/jpush/client/Android/android_3rd_guide)

商户开通后，财务按商户控制台显示的获批比例分别设置 `WECHAT_PAY_MAX_SPLIT_BPS`、`ALIPAY_MAX_SPLIT_BPS`，单位为万分比。

## 腾讯云预发和生产部署

| 需要的资源                                | 配置位置及首轮验证起点                                                                                                   | 注入位置                                                                                                    | 提供人           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------------- |
| 两套 CLB、HTTPS 证书及域名                | 腾讯云负载均衡及证书控制台。HTTPS 监听器转发至各环境独立的应用节点                                                       | 各环境域名、`EDGE_BIND_IP`、`EDGE_PORT`、`TRUSTED_CLB_CIDR`                                                 | 运维负责人       |
| 每套两台 CVM                              | 首轮容量验证以每台 4 vCPU、8 GiB 开始。按预发压测确定正式资源                                                            | GitHub Environment 的 `DEPLOY_HOSTS`、`DEPLOY_SSH_USER`、`DEPLOY_SSH_PRIVATE_KEY`、`DEPLOY_SSH_KNOWN_HOSTS` | 运维负责人       |
| 各环境独立 PostgreSQL 16/PostGIS 和 Redis | PostgreSQL 首轮容量验证用 4 vCPU、16 GiB，启用自动备份及时间点恢复。Redis 起点 2 GiB，按缓存命中、队列积压和实际流量调整 | `DATABASE_URL`、`REDIS_URL`、独立备份与恢复连接                                                             | 运维负责人       |
| GHCR 镜像读取授权、生产审核人、备份存储   | GitHub Packages、GitHub Environments、腾讯云备份存储                                                                     | 节点镜像仓库凭证、生产环境 Required reviewers，备份归档访问策略                                             | 项目及运维负责人 |

资源规格为容量验证起点，依项目压测决定正式数量和规格。预发需可以验证等同规格、同网络拓扑的真实部署。[腾讯云 CLB](https://cloud.tencent.com/document/product/214)

## 应用商店上架签名与合规材料（M10.6）

| 需要的配置 / 材料                                           | 申请或生成位置                                                 | 注入位置                                                                                                                                  | 提供人             |
| ----------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| iOS 正式 Bundle ID、Apple Distribution 证书与描述文件       | Apple Developer 与 App Store Connect                           | Xcode Signing & Capabilities、`APPLE_IAP_BUNDLE_ID`、`APPLE_LOGIN_AUDIENCES`                                                              | 项目及移动端负责人 |
| Android 发布签名 Keystore（`.jks`）及口令                   | 本地离线生成并存入密钥库（严禁提交仓库）                       | `ANDROID_KEYSTORE_PATH`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD` 或 `apps/mobile/android/key.properties` | 移动端及运维负责人 |
| 移动端崩溃上报 DSN                                          | Sentry 或兼容服务移动端独立项目                                | 构建参数 `--dart-define=SENTRY_DSN=...`（留空时关闭）                                                                                     | 运维负责人         |
| 正式用户协议、隐私政策、达人服务协议、虚拟币规则 HTTPS 链接 | 法务定稿并托管到正式域名                                       | 数据库 `app_configs` 的 `agreements` 配置项                                                                                               | 法务及运营负责人   |
| 软著 / APP ICP 备案、各渠道开发者账号与提审演示白名单账号   | 工信部备案系统、Apple / 华为 / 小米 / OPPO / vivo / 应用宝后台 | 应用市场后台与 [提审说明](APP_REVIEW_NOTES.md)                                                                                            | 项目及运营负责人   |

## M10 App 1 · 腾讯验证码

在腾讯验证码控制台开通 Web 验证，配置 `API_ORIGIN` 所在 HTTPS 域名。Flutter 编译参数传入公开的 `TENCENT_CAPTCHA_APP_ID` 和 `API_ORIGIN`，应用密钥和 CAM 凭证只在服务端配置。提供可测域名、应用 ID 与沙箱账号，验证过期、重试和取消。

## M10 App 2 · 微信和 Apple 登录

- 待凭证实测。配置微信开放平台 AppID、Android 正式 ANDROID_APPLICATION_ID 与签名证书 MD5、iOS Bundle ID 和 Team ID、Universal Link（HTTPS，以 / 结尾），部署 apple-app-site-association。Android 沿用签名环境变量，微信的回调 Activity 由插件按 applicationId 合并。
- 在未跟踪的 ios/Flutter/Providers.xcconfig 填写 WECHAT_LOGIN_APP_ID 和 WECHAT_LINK_HOST（仅域名）。Dart 编译参数传同一 AppID、WECHAT_UNIVERSAL_LINK 和登录开关。Apple 开发者后台启用 Sign in with Apple、Associated Domains 并更新描述文件，服务端配置 APPLE_LOGIN_AUDIENCES 和微信密钥。

## M10 App 3 · 支付与内购

- 待凭证实测。需要与登录一致的微信 AppID、APP 支付及分账权限，支付宝 APP 支付和分账权限、签名与回调域名，确认支付宝回跳 Scheme 为 Bundle ID 加 .alipay。Apple 需启用 In-App Purchase、配置与数据库一致的商品 ID、订阅组、沙箱账号和通知地址。测试待批准、断网杀进程、退款、续订和渠道账单。

## M10 App 4 · 正式协议和聊天

- 提供法务定稿的 user、privacy、expert、coin 四份 HTTPS 静态页面，配置 app_configs.agreements。提供腾讯 IM 测试应用，配置发送前后回调、审核策略及黑名单错误提示，核对实际图片域名。待凭证实测。
