# 应用商店提审与上架准备说明（iOS / Android）

适用阶段：M10.6 · 应用商店上架准备

## 1. 审核测试账号与功能演示路径

> 重要原则：生产数据库**不包含**开发种子账号。提审前由运维在生产环境创建专用审核白名单账号（仅用于应用商店审核期，审核通过后立即停用或回收），并把手机号与固定测试验证码配置到审核通道中填入 App Store Connect / 各安卓应用市场「审核备注」。

- **登录方式**：短信验证码登录（手机号 + 6 位验证码）；若开启微信登录（`WECHAT_LOGIN_ENABLED=true`），iOS 端同步展示「通过 Apple 登录（Sign in with Apple）」。
- **审核演示账号占位（提审前替换为生产审核白名单账号）**：
  - 买家演示账号：`REPLACE_WITH_REVIEW_BUYER_PHONE` / 审核短信验证码：`REPLACE_WITH_REVIEW_CODE`
  - 达人演示账号：`REPLACE_WITH_REVIEW_EXPERT_PHONE` / 审核短信验证码：`REPLACE_WITH_REVIEW_CODE`
- **完整核心路径**：
  1. **首次启动隐私与年龄提示**：展示《用户协议》《隐私政策》《个人信息收集清单》《第三方 SDK 共享清单》及「未满 18 周岁限制提示」；未点击同意前不初始化任何第三方 SDK、不发起网络请求。
  2. **浏览与搜索**：进入「首页」查看分类与推荐技能，或使用搜索查找技能。
  3. **实名认证与发布技能**：「我的 → 实名认证」完成成年人实名核验后，在「我的 → 我的技能」发布技能并经审核上架。
  4. **下单、线下安全提示与支付**：选择技能进入「确认预约」；选择线下服务时展示「线下服务安全提示」并要求勾选确认，获取报价后创建订单并完成支付。
  5. **履约与一键求助**：达人接单、签到并完成服务；线下履约中订单页顶部展示「线下见面安全提示」及红色「一键求助（SOS）」按钮（对接 `POST /api/v1/orders/sos`）。
  6. **确认完成与评价**：买家在订单详情确认完成并提交星级评价。
  7. **账号注销（App Store 5.1.1(v)）**：进入「我的 → 账号注销」（或「我的 → 设置 → 账号注销」），校验绑定手机号与注销验证码即可提交注销申请（7 天冷静期内支持撤销，到期后自动匿名化）。

---

## 2. iOS App Store 上架核查

### 2.1 基础标识与视觉素材清单

- **Bundle ID**：工程默认 `com.skillplatform.skillPlatform`（正式提审前在 Xcode Target `Runner` 修改为公司正式 Bundle ID，并与后端 `APPLE_IAP_BUNDLE_ID`、`APPLE_LOGIN_AUDIENCES` 保持一致）。
- **App Icon**：`apps/mobile/ios/Runner/Assets.xcassets/AppIcon.appiconset` 已就位，正式上线前替换为品牌设计终稿（含 1024×1024 无透明通道主图标）。
- **启动图**：`apps/mobile/ios/Runner/Base.lproj/LaunchScreen.storyboard` + `LaunchImage.imageset`，正式上线前替换品牌视觉图。
- **App Store 截图素材清单**（每规格准备 5–6 张，覆盖：首页找技能、技能详情、预约下单、订单安全保障、个人中心与隐私设置）：
  - iPhone 6.9" 显示屏：`1320 × 2868 px`（必需）
  - iPhone 6.5" 显示屏：`1284 × 2778 px`（兼容必填）
  - iPhone 5.5" 显示屏：`1242 × 2208 px`（可选兼容）

### 2.2 `PrivacyInfo.xcprivacy` 与权限用途说明

- 隐私清单文件：[PrivacyInfo.xcprivacy](../apps/mobile/ios/Runner/PrivacyInfo.xcprivacy)（已加入 `Runner.xcodeproj` 资源打包阶段，随 `Runner.app` 一同归档）。
- **跟踪声明**：`NSPrivacyTracking = false`，不使用 IDFA，不进行跨应用跟踪。
- **涵盖第三方 SDK**：Flutter 引擎、`flutter_secure_storage`、`tencent_cloud_chat_sdk`、`jpush_flutter`、`url_launcher`（Required Reason API 声明包含 `UserDefaults (CA92.1)`、`FileTimestamp (C617.1)`、`SystemBootTime (35F9.1)`、`DiskSpace (E174.1)`）。
- **`Info.plist` 权限说明**：已配置 `NSLocationWhenInUseUsageDescription`、`NSCameraUsageDescription`、`NSPhotoLibraryUsageDescription`、`NSMicrophoneUsageDescription`、`NSFaceIDUsageDescription`，并设置 `ITSAppUsesNonExemptEncryption = false`。

### 2.3 Apple 关键审核条款合规核对

- **5.1.1(v) 账号注销**：App 内直接可提交和撤销注销申请，无需跳转外部网页或联系客服。
- **4.8 Sign in with Apple**：登录页通过 `appleLoginEnabled = bool.fromEnvironment('APPLE_LOGIN_ENABLED') || wechatLoginEnabled` 强制绑定——只要启用微信登录，必同步展示「通过 Apple 登录」。正式打包前需在 Apple Developer 开启 Sign in with Apple Capability 并在 `Runner.entitlements` 添加 `com.apple.developer.applesignin`。
- **3.1.1 应用内购买（IAP）**：虚拟币与 VIP 仅走 Apple IAP，客户端全量页面及协议文案不出现任何引导至微信/支付宝或外部网页购买虚拟币/VIP 的文字或链接。
- **年龄分级**：App Store Connect 分级建议设为 **17+**，并在首次隐私弹窗与登录页显著提示「仅面向年满 18 周岁成年人」。

### 2.4 iOS 归档构建命令

```sh
cd apps/mobile
# 1. 本地无证书验证 Archive 产物
flutter build ios --release --no-codesign \
  --dart-define=API_ORIGIN=https://api.example.com \
  --dart-define=APP_BUILD_NUMBER=1
xcodebuild -workspace ios/Runner.xcworkspace -scheme Runner \
  -configuration Release -destination 'generic/platform=iOS' \
  -archivePath build/ios/archive/Runner.xcarchive \
  archive CODE_SIGNING_ALLOWED=NO

# 2. 正式签名上传 App Store Connect（配置 Apple Distribution 证书与 ExportOptions.plist）
flutter build ipa --release \
  --dart-define=API_ORIGIN=https://api.example.com \
  --dart-define=APP_BUILD_NUMBER=1 \
  --dart-define=SENTRY_DSN=https://<key>@<sentry-host>/<project>
```

---

## 3. Android 各大应用商店上架核查

### 3.1 签名配置（密钥不入库）

- 支持两种注入方式（优先级：环境变量 > `apps/mobile/android/key.properties`）：
  - 环境变量：`ANDROID_KEYSTORE_PATH`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`
  - 本地文件：复制 [key.properties.example](../apps/mobile/android/key.properties.example) 为 `apps/mobile/android/key.properties`（已被 `.gitignore` 忽略）。
- 正式 release 构建若未配置签名密钥会直接报错中止，防止误将 debug 签名包发布上线；本地测试发布包需显式传入 `-PuseTestSigning=true`（或 `ANDROID_ALLOW_TEST_SIGNING=true`）。

### 3.2 多渠道打包

已在 `apps/mobile/android/app/build.gradle.kts` 配置 `channel` 维度 6 个渠道：`official`、`huawei`、`xiaomi`、`oppo`、`vivo`、`yingyongbao`，并将渠道名写入 `AndroidManifest.xml` 的 `SKILL_PLATFORM_CHANNEL` metadata。

```sh
cd apps/mobile
# 以华为渠道为例（使用正式签名）
flutter build apk --release --flavor huawei \
  --dart-define=API_ORIGIN=https://api.example.com \
  --dart-define=APP_BUILD_NUMBER=1

# 批量构建 5 大应用市场测试签名发布包（需本机安装 Android SDK）
for ch in huawei xiaomi oppo vivo yingyongbao; do
  ANDROID_ALLOW_TEST_SIGNING=true flutter build apk --release --flavor "$ch" \
    --dart-define=API_ORIGIN=https://api.example.com \
    --dart-define=APP_BUILD_NUMBER=1
done
```

### 3.3 Android 隐私合规与 SDK 初始化核查

| SDK / 模块                | 同意隐私政策前行为                   | 实际初始化时机                                                                                      | 拒绝权限降级表现                                                 |
| ------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `PrivacyConsentGate`      | 拦截应用入口，零网络请求             | 启动即展示，等待用户主动同意                                                                        | 点击「暂不同意并退出」直接退出应用且不采集任何信息               |
| `SkillApi` 自动登录刷新   | 不发起 `/auth/refresh`               | 仅在用户同意隐私政策后恢复会话                                                                      | 刷新失败返回登录页                                               |
| `tencent_cloud_chat_sdk`  | 不调用 `initSDK` / `login`           | 同意隐私政策、登录并进入消息页主动启用后初始化                                                      | 未启用时展示安全占位，不影响其他模块                             |
| `jpush_flutter`           | 不调用 `setup` / `getRegistrationID` | 同意隐私政策且在设置页主动点击「授权此设备接收推送」后初始化；显式关闭 IMEI/IMSI/MAC/Wi-Fi/GPS 采集 | 拒绝 `POST_NOTIFICATIONS` 后 `MainActivity` 返回 `false`，不闪退 |
| `CrashReporter`（Sentry） | 保持禁用不上报                       | 同意隐私政策且配置 `SENTRY_DSN` 后启用，自动脱敏 Token/手机号/身份证号                              | 未配置或网络失败静默降级                                         |

- App 内已提供《个人信息收集清单》与《第三方 SDK 共享清单》独立页面，在首次隐私弹窗、登录页及「我的 → 设置」均可随时查看。
- `AndroidManifest.xml` 已显式关闭明文流量（`android:usesCleartextTraffic="false"`）与系统备份（`android:allowBackup="false"`）。

### 3.4 国内安卓市场上架所需资质（由项目负责人准备）

- 软件著作权登记证书 / 电子版权认证证书
- APP ICP 备案号（工信部备案，需配置签名 MD5/SHA-1 公钥指纹）
- 各大应用市场开发者企业认证（华为、小米、OPPO、vivo、应用宝）与对应推送厂商通道配置（详见 [CREDENTIALS_NEEDED.md](CREDENTIALS_NEEDED.md)）
