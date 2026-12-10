# 技能平台移动端

Flutter 3.50、Riverpod 和 Dio。iOS 和 Android 工程位于 `ios` 和 `android`。

## 本地 Mock 联调

在仓库根目录按 [启动说明](../../README.md) 启动 API、PostgreSQL、Redis 和 MinIO。在本目录运行 `flutter pub get`，再选择已经启动的模拟器。

```sh
flutter devices
flutter run -d <iOS-模拟器-ID> --dart-define=MOCK_MODE=true
flutter run -d <Android-模拟器-ID> --dart-define=MOCK_MODE=true
```

iOS 模拟器默认连接 `http://127.0.0.1:3000`，Android 模拟器默认连接 `http://10.0.2.2:3000`。可用 `--dart-define=API_ORIGIN=https://...` 指定 API 地址。发行构建要求 HTTPS，开发模式才启用模拟入口，应用中没有请求签名密钥。

先用测试手机号验证码 `123456` 登录两次，分别作为买家和达人。完善资料后，从「我的」进入实名认证。填写通过日期与校验位检查的合成测试证件，避免输入真实敏感信息。已实名达人可以发布线上技能并用「模拟审核通过」上架。买家从首页选技能、获取报价并下单，在订单详情模拟微信支付。达人从「我接的单」接单、开始服务并标记完成。买家从「我下的单」确认完成并评价。

需求发布时先预付。退出后可从「需求 → 我的」恢复待支付需求。选择达人后打开关联订单继续服务。附近查询和线下位置操作当前支持填写经纬度。消息为腾讯云 IM 占位，真实支付和人脸 SDK 待接入。

## 验证

```sh
flutter analyze
flutter test
flutter test --dart-define=API_ORIGIN=http://127.0.0.1:3000 \
  --dart-define=MOCK_MODE=true --dart-define=M8_SMOKE=true
```

最后一条命令需要运行中的本地开发 API，会创建合成账号、技能和交易，用于验证 Flutter API 客户端与后端的交易流程。这是 Flutter 客户端接口检查。

### iOS 与 Android 模拟器验收

先启动本地开发 API 和目标模拟器，再在本目录通过 `flutter devices` 找到设备 ID。分别在 iOS 和 Android 上执行以下命令。

```sh
flutter pub get
flutter test integration_test/order_lifecycle_test.dart -d <模拟器-ID> \
  --dart-define=MOCK_MODE=true
```

测试会操作实际 App 页面，完成首次隐私政策同意后注册两个合成账号，并走完实名认证、发布技能、下单、模拟支付、达人接单、买家确认、五星评价与账号注销全流程。每次运行创建一笔开发订单，成功时会输出 `M8_ACCEPTANCE_ORDER`，可用于核对付款与结算流水。

## 发布构建与提审准备

- 隐私清单、权限说明、审核测试路径与多渠道签名打包命令详见 [应用商店提审说明](../../docs/APP_REVIEW_NOTES.md)。
- 发行构建通过 `--dart-define=API_ORIGIN=https://...`、`--dart-define=APP_BUILD_NUMBER=...` 与可选 `--dart-define=SENTRY_DSN=...` 注入配置；Android 渠道使用 `--flavor huawei|xiaomi|oppo|vivo|yingyongbao|official`。
