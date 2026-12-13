# 技能服务平台 · API 设计

> 按 7 个服务组织：Account / Identity / Home / Mine / User / Discover / Config
> 配套数据表见 [初始迁移](../db/migrations/0001_init.sql)

---

## 0. 通用约定

`GET /health` 检查 PostgreSQL 和 Redis。Swagger UI 位于 `/api/docs`，OpenAPI JSON 位于 `/api/docs-json`。这三个入口独立于业务接口前缀。

| 项目 | 约定 |
|---|---|
| 风格 | REST + JSON，前缀 `/api/v1` |
| 鉴权 | `Authorization: Bearer <access_token>`（JWT，2 小时）；`refresh_token` 30 天，存库可吊销 |
| 金额 | 一律整数「分」 |
| 时间 | ISO 8601，带时区，如 `2026-12-02T15:00:00+08:00` |
| 分页 | 游标分页：`?cursor=xxx&limit=20`，返回 `next_cursor`；后台可用页码分页 |
| 幂等 | 所有创建订单、支付、提现、扣币接口要求请求头 `Idempotency-Key` |
| 签名 | 客户端请求带 `X-Timestamp` + `X-Nonce` + `X-Sign`（HMAC），防重放 |
| 风控 | 注册、登录、下单、提现、解锁联系方式等敏感接口带设备风控 token（腾讯天御 / 阿里云风险识别） |

**统一响应**

```json
{ "code": 0, "message": "ok", "data": { ... }, "request_id": "..." }
```

**常用错误码**

| code | 含义 |
|---|---|
| 0 | 成功 |
| 40001 | 参数错误 |
| 40101 | 未登录 / token 过期 |
| 40301 | 未实名（需先完成实名认证） |
| 40302 | 被对方拉黑 / 无权限 |
| 40303 | 安全验证缺失或失效，重新获取腾讯验证码票据后重试一次 |
| 40901 | 状态冲突（如订单已取消） |
| 42901 | 请求过于频繁 |
| 46001 | 余额 / 虚拟币不足 |
| 46002 | 内容审核未通过 |
| 50000 | 服务器错误 |

---

启用应用签名时，使用 `X-Timestamp`（Unix 秒）、`X-Nonce` 和 `X-Sign`。待签名字符串依次连接 HTTP 方法、原始路径和查询串、时间戳、随机数以及原始请求体的 SHA-256 十六进制，分隔符为换行。签名为 HMAC-SHA-256 十六进制。签名模式下时间误差最多 5 分钟，同一个 nonce 只接受一次。本地开发默认关闭应用签名。

## 1. AccountService · 账号

| 方法 | 路径 | 说明 | 鉴权 |
|---|---|---|---|
| POST | `/auth/sms-code` | 发送验证码 `{phone, scene: login\|register\|reset\|change_phone\|delete}` | 否 |
| POST | `/auth/login/sms` | 验证码登录（新手机号自动注册）`{phone, code}` → tokens | 否 |
| POST | `/auth/login/password` | 密码登录 `{phone, password}` | 否 |
| POST | `/auth/login/wechat` | 微信登录 `{code}`；未绑手机返回 `need_bind_phone` | 否 |
| POST | `/auth/login/apple` | Apple 登录 `{identity_token}`（iOS 上架有第三方登录就必须提供） | 否 |
| POST | `/auth/refresh` | 刷新 token `{refresh_token}` | 否 |
| POST | `/auth/logout` | 退出登录，吊销 refresh_token | 是 |
| POST | `/account/profile/init` | 注册后完善资料 `{nickname, gender, avatar_url, birthday}` | 是 |
| PUT | `/account/password` | 修改密码 `{code, new_password}` | 是 |
| POST | `/account/password/reset` | 忘记密码 `{phone, code, new_password}` | 否 |
| PUT | `/account/phone` | 换绑手机 `{old_code, new_phone, new_code}` | 是 |
| GET | `/account/me` | 当前账号信息（含实名状态、VIP、等级概要） | 是 |
| POST | `/account/deletion` | 申请注销 `{reason, code}` → 返回冷静期结束时间 | 是 |
| DELETE | `/account/deletion` | 撤销注销申请 | 是 |

**本地开发与登录约定**

- 开发验证码为 `123456`。支持 `login` 或 `register` 场景的验证码登录。密码变更和重置使用 `reset`，换绑手机号的两端使用 `change_phone`，注销申请使用 `delete`。验证码有效 5 分钟且只能消费一次。
- 第三方登录未绑定手机号时返回 `{need_bind_phone, bind_token, expires_in}`。使用同一个登录接口提交 `{bind_token, phone, sms_code}` 完成绑定。绑定凭证有效 5 分钟。
- 刷新会轮换令牌并结束旧会话。`POST /auth/logout` 根据当前 access token 的会话吊销相应的 refresh token。
- `GET /account/me` 返回脱敏手机号、账号状态和等级概要。冷静期内可登录查询和撤销注销。

**规则**
- 验证码：同一手机号 60 秒 1 次、每天 10 次，同一 IP 每小时 30 次
- 注销前置检查：无进行中订单、无纠纷、余额已提现（或明确放弃），否则拒绝并说明原因

---

## 2. IdentityService · 实名与认证

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/identity/status` | 认证中心：实名、人脸、芝麻信用、资质认证各项状态 |
| POST | `/identity/face/start` | 发起人脸核验 `{real_name, id_card}` → 服务端调用腾讯云/阿里云获取 `biz_token` 返回给 SDK |
| POST | `/identity/face/finish` | 客户端通知核验流程结束 `{biz_token}` → **服务端主动向服务商查询结果**后落库，返回 passed/failed |
| POST | `/identity/face/callback` | 服务商异步回调（服务端对服务端，验签） |
| POST | `/identity/certifications` | 提交资质认证 `{cert_type: qualification, title, proof_url}` → 进入人工审核 |
| GET | `/identity/certifications` | 我的资质列表 |

**规则（改进点）**
- ⚠️ 不接收客户端上报的 `isSuccess` / `liveRate`。`finish` 接口只拿 `biz_token`，结果必须由服务端向服务商查询，避免伪造实名
- 同一身份证号只能绑定一个已实名账号（`uq_identity_passed_card`）
- 未满 18 岁不允许成为达人，也不允许下单线下类服务
- **成为达人、下单线下服务、提现** 三个动作前置要求实名通过（错误码 40301）

- 人脸核验凭证有效 20 分钟。校验身份证号码和出生日期后创建凭证。Mock 模式下，姓名含「失败」会得到服务端核验失败。
- Mock 回调使用 `X-Face-Signature`，为 `FACE_CALLBACK_SECRET`（十六进制密钥）对原始请求体生成的 HMAC-SHA-256 十六进制。通过签名后，服务端使用 `biz_token` 主动查询核验结果。
- 已实名账号提交资质后返回 `pending`，同一事务创建待人工审核记录。

---

## 3. HomeService · 首页、技能、派单、订单

### 3.1 首页与搜索

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/home/feed` | 首页聚合：banner、分类入口、推荐达人、推荐技能 `?city_code=` |
| GET | `/categories` | 技能分类树 |
| GET | `/skills` | 技能列表 `?category_id=&gender=&service_mode=&sort=recommend\|distance\|price\|rating&cursor=` |
| GET | `/skills/{id}` | 技能详情（含达人简介、评价摘要、是否可上门、预估车费） |
| GET | `/nearby/users` | 附近的人 `?lat=&lng=&radius_km=&gender=&level=` |
| GET | `/nearby/skills` | 附近的技能 |
| GET | `/cities/hot` | 热门城市 |
| PUT | `/me/location` | 上报位置 `{lat, lng, city_code}`（前台每 10 分钟最多 1 次） |
| GET | `/search` | 搜索 `?q=&type=user\|skill\|demand` |

**技能浏览与附近查询**

- 列表返回 `{items,next_cursor}`。排序支持 `recommend`、`distance`、`price` 和 `rating`，并以技能 ID 区分页内同分记录。
- 距离相关请求可传 `lat` 和 `lng`。已登录且上报位置的账号可使用最近位置。附近接口默认半径 10 公里，可查询 0.1 至 200 公里。
- 附近接口使用 PostGIS，返回距离单位为米，隐私设置可以隐藏距离或退出附近结果。技能详情可返回整数分的预估车费，实际金额以后端下单报价为准。
- 搜索根据 `type` 返回技能、用户或已公开的需求摘要。当前需求搜索摘要省略发布人资料。

**推荐排序建议**：`score = 相关度 × 等级权重(grade_levels.recommend_weight) × 评分因子 × 距离衰减`，并对新达人做一定曝光扶持。

### 3.2 派单（需求）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/demands` | 发布需求 `{category_id, theme, description, gender_pref, is_anonymous, service_mode, meeting_time, address, lat, lng, budget}` → 状态 `pending_payment`，返回支付参数 |
| GET | `/demands` | 需求广场 `?scope=nearby\|city\|mine&category_id=&cursor=` |
| GET | `/demands/{id}` | 需求详情（含报名列表 `applications`、点赞数；匿名时隐藏发布人信息） |
| POST | `/demands/{id}/like` / DELETE 同路径 | 点赞 / 取消 |
| POST | `/demands/{id}/applications` | 达人报名 `{message, quote}`（需实名 + 已是达人） |
| DELETE | `/demands/{id}/applications/me` | 撤回报名 |
| POST | `/demands/{id}/choose` | 发布人选中达人 `{application_id}` → **自动生成订单**，预付款转为订单款 |
| GET | `/demands/{id}/payment` | 发布者继续未过期的原预付支付单 |
| GET | `/demands/{id}/close-preview` | 关闭前预览：可退金额、原因说明 |
| POST | `/demands/{id}/close` | 关闭需求 `{reason}` → 原路退款 |

**派单状态机**

```
pending_payment ──支付成功──▶ open ──选中达人──▶ chosen ──订单完成──▶ completed
       │                      │
       └──超时未付──▶ closed   ├──发布人关闭──▶ closed（全额退款）
                              └──到期无人选──▶ expired（全额退款）
```

- 发布需传 `Idempotency-Key`。可选 `channel` 为 `wechat`、`alipay` 或 `balance`，默认微信。余额预付成功时立即为 `open`，其余渠道复用统一回调和开发模拟支付入口。
- 广场展示有效的已预付需求。城市可从登录用户资料读取或传入 `city_code`。附近列表可传 `lat`、`lng` 和 `radius_km`，也可使用已上报位置。
- 选中后返回 `order_id`、`order_status` 和 `total_amount`。报名表示接单意向，选中生成已接单订单，金额等于原始预付款。
- 匿名需求的发布、列表、详情、搜索及关联订单均隐藏发布者身份。发布人可读取报名列表，其他用户仅可读取自己的报名。

### 3.3 订单

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/orders/quote` | 下单前试算 `{skill_id, quantity, service_mode, service_start_at, lat, lng, coupon_id}` → 单价、车费、优惠、实付 |
| POST | `/orders` | 技能直约下单（同上参数）→ `pending_payment` |
| POST | `/orders/{id}/pay` | 发起支付 `{channel: balance\|wechat\|alipay}` → 返回渠道支付参数 |
| POST | `/payments/notify/{channel}` | 微信 / 支付宝异步通知（验签，幂等） |
| GET | `/orders` | 订单列表 `?role=buyer\|expert&status=&cursor=` |
| GET | `/orders/{id}` | 订单详情 + 状态时间线（order_events） |
| POST | `/orders/{id}/accept` | 达人接单（限时，如 30 分钟内，超时自动取消退款） |
| POST | `/orders/{id}/reject` | 达人拒单 → 全额退款 |
| POST | `/orders/{id}/checkin` | 开始服务 / 见面签到 `{lat, lng}`（线下单记录位置） |
| POST | `/orders/{id}/finish` | 达人标记完成 |
| POST | `/orders/{id}/confirm` | 用户确认完成 → 触发结算分账 |
| POST | `/orders/{id}/cancel` | 取消 `{reason}`，按取消规则计算退款 |
| POST | `/orders/{id}/dispute` | 发起纠纷 `{reason, evidence[]}` → 冻结结算，转人工 |
| POST | `/orders/{id}/review` | 评价 `{rating, content, images, is_anonymous}` |
| POST | `/reviews/{id}/reply` | 达人回复评价 |
| DELETE | `/orders/{id}` | 用户侧删除（软删，仅隐藏） |
| POST | `/orders/sos` | 一键求助：上报订单号 + 实时位置给客服（线下服务安全兜底） |

**订单状态机**

```
pending_payment ─支付─▶ paid ─达人接单─▶ accepted ─签到─▶ in_service ─达人完成─▶ pending_confirm
      │                 │                  │                                       │
   超时关闭        拒单/超时未接        双方取消(按规则退款)            用户确认 / 48h 自动确认
      ▼                 ▼                  ▼                                       ▼
  cancelled         refunded           refunding→refunded                     completed ─▶ 结算分账

任一已付款状态 ─发起纠纷─▶ disputed ─后台仲裁─▶ refunded / completed / 部分退款
```

**取消退款规则（示例，由 app_configs 配置）**

| 时机 | 用户取消 | 达人取消 |
|---|---|---|
| 达人接单前 | 全额退 | — |
| 接单后、开始前 24h 以上 | 全额退 | 全额退 + 达人扣信用分 |
| 开始前 24h 内 | 退 80%，20% 补偿达人 | 全额退 + 达人扣信用分 |
| 服务开始后 | 只能走纠纷 | 只能走纠纷 |

**车费计算**：`trip_fee = 地图 API 驾车距离(km) × 2(往返) × trip_fee_per_km`，在 `/orders/quote` 计算并锁定到订单。

- 创建订单和发起支付须传 `Idempotency-Key`。同一账号、操作和请求参数在 24 小时内可重复使用同一个键，业务数据与首次成功响应一致。更换参数后使用新键。
- 下单时以服务端的单价、车费、优惠券和抽成比例生成订单快照。优惠券付款前锁定，未支付取消时按有效期释放，支付成功后标记使用。
- 本地开发在发起微信或支付宝支付后，可由付款人调用 `POST /dev/payments/{id}/succeed`。路径 ID 为支付记录 ID。Mock 渠道回调也可使用 `{payment_no, trade_no}` 和 `X-Payment-Signature`。签名为 `MOCK_PAYMENT_WEBHOOK_SECRET` 对原始请求体计算的 HMAC-SHA-256 十六进制。
- 线下签到需要经纬度。订单确认前的纠纷会暂停结算。订单已完成、已取消或已退款后，任一方可隐藏自己的展示记录。

---

## 4. MineService · 我的、技能管理、钱包

### 4.1 达人技能管理

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/me/skills` | 我的技能列表 |
| POST | `/me/skills` | 申请 / 新建技能 `{category_id, title, description, price, price_unit, service_modes, service_radius_km, media[]}` → `reviewing` |
| PUT | `/me/skills/{id}` | 编辑（编辑后重新进入审核） |
| DELETE | `/me/skills/{id}` | 删除展示入口并保留业务关联 |
| POST | `/me/skills/{id}/online` / `offline` | 上架 / 下架 |
| POST | `/me/skills/{id}/recommend` | 设为主推技能 |
| GET | `/me/expert/dashboard` | 达人工作台：待接单、进行中、本月收入、评分 |

- `media` 项使用 `{media_type: image|video, url}`。编辑提交 `media` 时替换媒体，省略时沿用现有媒体。
- 本地开发可用技能所属账号调用 `POST /dev/skills/{id}/review`，提交 `{decision: pass|block, reason?}` 模拟审核。拒绝时填写原因。

### 4.2 钱包与提现

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/me/wallet` | 余额、冻结、虚拟币、抽成比例、最低提现额、手续费说明 |
| GET | `/me/wallet/ledger` | 资金流水 `?account=balance\|coin&cursor=` |
| POST | `/me/withdrawals` | 申请提现 `{amount, channel, account_info}` → 冻结余额，进入审核 |
| GET | `/me/withdrawals` | 提现记录 |

- 提现申请需传 `Idempotency-Key`，并使用 `account_info` 对象提交渠道账户资料。账户资料加密保存，列表返回申请状态和金额。
- 申请后冻结余额。审批通过后进入打款流程，成功扣减冻结金额，拒绝或失败则解冻回余额。

### 4.3 虚拟币与内购

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/coins/products` | 充值档位 `?platform=ios` |
| POST | `/iap/apple/verify` | 上报 StoreKit 2 交易 `{signed_transaction}` → 服务端验签（JWS）+ 查询 App Store Server API → 到账 |
| POST | `/iap/apple/notify` | App Store Server Notifications V2（退款时扣回虚拟币） |
| GET | `/me/coins/records` | 虚拟币收支记录 |

- 开发环境可将 `signed_transaction` 设为包含 `transaction_id`、`product_id` 和可选 `original_transaction_id` 的 JSON 字符串。普通测试字符串使用默认 60 币商品和字符串摘要作为交易标识。
- Mock 通知接收 `{signedPayload}`。其字符串内容是含 `notification_type` 和 `transaction_id` 的 JSON。使用 `MOCK_APPLE_WEBHOOK_SECRET` 对原始 HTTP 请求体做 HMAC-SHA-256，十六进制结果放在 `X-Apple-Signature`。退款使用购买时实际到账的虚拟币数量，允许余额暂时为负，偿清前禁止新的解锁。

### 4.4 优惠券、等级、VIP

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/me/coupons` | 我的优惠券 `?status=unused\|used\|expired` |
| GET | `/me/coupons/available` | 某笔订单可用券 `?skill_id=&amount=` |
| GET | `/me/grade` | 等级、积分、下一级所需积分、推荐权重 |
| GET | `/grade/privileges` | 等级特权列表 |
| GET | `/me/grade/tasks` | 成长任务及完成状态 |
| GET | `/vip/plans` | VIP 套餐（iOS 走自动续期订阅） |

### 4.5 社交关系（我的）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/me/following` / `/me/followers` | 关注 / 粉丝 |
| GET | `/me/likes` | 我赞过的视频 |
| GET | `/me/liked-by` | 赞过我的人（可做 VIP 特权） |
| GET/PUT | `/me/settings` | 通知与隐私设置 |

**资金规则（改进点）**
- ⚠️ **钱不经过平台自有账户**：线上支付使用微信支付「分账」/ 支付宝「分账」或持牌机构的担保交易；订单完成后按 `platform_fee_rate` 分账给达人，避免形成资金池
- `balance` 只承接：分账失败兜底、退款到余额（用户选择时）。所有变动必须同时写 `wallet_ledger`，与 `wallets` 在同一事务内，`UNIQUE(purpose, biz_type, biz_id, account)` 保证幂等
- **虚拟币不可提现、不可转赠**，只能用于平台内虚拟服务（解锁联系方式、道具）。iOS 上虚拟币和 VIP 必须用苹果内购
- 提现：实名必需；单日次数和金额上限；首次提现和大额提现人工审核

---

## 5. UserService · 用户与社交

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/users/{id}` | 用户主页：资料、认证徽章、技能、视频、评分（被拉黑时 403） |
| PUT | `/me/profile` | 修改资料（昵称、头像、简介进入内容审核） |
| POST | `/users/{id}/follow` / DELETE 同路径 | 关注 / 取消 |
| POST | `/users/{id}/block` / DELETE 同路径 | 拉黑 / 解除 |
| GET | `/me/blocks` | 黑名单 |
| GET | `/report-reasons` | 举报原因列表 |
| POST | `/reports` | 举报 `{target_type, target_id, reason_id, content, images}` |
| POST | `/users/{id}/visit` | 记录访问（App 打开主页时调用；对方关闭访客记录时忽略） |
| GET | `/me/visitors` | 谁看过我 |
| GET | `/users/{id}/contact` | 联系方式状态：`{is_open, unlocked, unlock_price, my_coin_balance}` |
| POST | `/users/{id}/contact/unlock` | 解锁联系方式（扣虚拟币，VIP 按特权免费次数）→ 返回微信号 |
| PUT | `/me/contact` | 达人设置联系方式 `{is_open, wechat?, unlock_price?}` |

- 解锁需传 `Idempotency-Key`。首次解锁依当前价格扣币或使用 VIP 次数。联系方式关闭或发生拉黑后，既有解锁也无法读取。
- 平台开关为 `feature_flags.contact_unlock`，开发种子开启。风险提示由 `/config` 的 `contact_unlock_notice` 提供。
- `/me/settings` 支持 `record_profile_visits` 与 `hide_visit_trace`，分别控制是否接收访客记录及自己是否留下记录。


**解锁联系方式规则**
- 只有达人主动开启 `user_contacts.is_open` 才可解锁；达人可随时关闭
- 解锁前双方都必须实名；对方拉黑你时不可解锁
- 同一对用户只扣一次（`UNIQUE(viewer_id, target_id)`）
- ⚠️ 合规提醒：引导线下私联会绕开平台担保，出事平台也难以取证。建议**优先引导站内 IM + 平台下单**，联系方式解锁作为可选功能，并在弹窗明确提示风险

**即时通讯**：直接使用腾讯云 IM / 网易云信。服务端只提供：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/im/usersig` | 获取 IM 登录签名 |
| POST | `/im/callback` | IM 回调：消息内容安全审核、拉黑关系拦截、陌生人消息开关 |

Mock 回调接收 `{from_id,to_id,text}`，用 `MOCK_IM_WEBHOOK_SECRET` 对原始请求体计算 HMAC-SHA-256，十六进制值放在 `X-IM-Signature`。关闭陌生消息时，收件人须已关注发件人。


---

## 6. DiscoverService · 短视频

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/videos/upload-sign` | 获取云点播上传签名 |
| POST | `/videos` | 发布 `{vod_file_id, cover_url, caption, skill_id, visibility, lat, lng}` → 机审后上线 |
| DELETE | `/videos/{id}` | 删除自己的视频 |
| GET | `/videos/feed` | 视频流 `?tab=recommend\|following\|city&city_code=&cursor=` |
| GET | `/users/{id}/videos` | 某用户的视频 |
| GET | `/videos/{id}` | 视频详情 |
| POST | `/videos/{id}/like` / DELETE 同路径 | 点赞 / 取消 |
| POST | `/videos/{id}/view` | 上报播放（Redis 计数） |
| POST | `/videos/{id}/share` | 上报分享，返回分享链接 |
| GET | `/videos/{id}/comments` | 评论列表（两级） |
| POST | `/videos/{id}/comments` | 评论 / 回复 `{content, parent_id}` |
| DELETE | `/comments/{id}` | 删除评论（作者或视频主） |
| GET | `/me/comments/received` | 收到的评论 |
| GET | `/me/comments/sent` | 我发出的评论 |
| POST | `/vod/callback` | 云点播回调：转码完成、审核结果 |

> 建议 MVP 阶段先不做短视频，用「图文动态」替代，审核和带宽成本都低得多。

---

## 7. ConfigService · 配置与平台能力

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/config` | 客户端全局配置：抽成比例展示、客服入口、协议链接、开关项 |
| GET | `/cities` | 城市列表（含是否已开城） |
| GET | `/banners` | 运营位 `?position=&city_code=` |
| GET | `/upload/credentials` | 获取临时上传凭证，资质照片使用 `?purpose=qualification` |
| POST | `/upload/audit` | 图片上传后提交审核 `{biz_type, url}` |
| GET | `/app/version` | 检查更新 `?platform=&build=` |
| POST | `/feedbacks` | 意见反馈 |
| GET | `/agreements/{type}` | 用户协议 / 隐私政策 / 达人服务协议 / 虚拟币规则 |

**上传与配置约定**

- 获取上传凭证和提交审核需要登录。MinIO 凭证有效 15 分钟，只能写入返回的 `prefix`。`url_style=path_style` 时 URL 为 `{endpoint}/{bucket}/{object_key}`。COS 的 `url_style=virtual_host` 时 URL 为 `{endpoint}/{object_key}`。图片限本人目录下已存在的 JPEG、PNG、WebP 或 GIF，最大 10 MiB。生产资质照片只接受私有桶的原始 URL，认证记录和审核队列中的查看链接有效 5 分钟。反馈可匿名提交。
- Banner 默认读取首页全国位。提供 `city_code` 时同时返回全国位和该城市有效运营位。协议入口返回 `{type,title,url,available}`，类型为 `user`、`privacy`、`expert`、`coin`。种子协议链接待运营配置。

---

## 8. 管理后台（Admin，单独鉴权）

以下路径均以 `/api/v1/admin` 为前缀。使用 `POST /auth/login` 提交管理员账号和密码，之后以独立 Bearer 会话访问管理接口。`GET /auth/me` 返回当前角色，`POST /auth/logout` 吊销当前会话。应用用户凭证无法访问管理接口。超级管理员有全部权限。

| 模块 | 主要接口 | 管理角色 |
| --- | --- | --- |
| 审核中心 | `GET /moderation`，`POST /moderation/:id/resolve` | 审核员 |
| 用户管理 | `GET /users`，`POST /users/:id/ban`，`GET /users/:id/identity`（脱敏并记录操作） | 客服 |
| 订单与纠纷 | `GET /orders`，`GET /disputes`，`POST /disputes/:id/arbitrate` | 客服可查，财务可查并仲裁 |
| 财务 | `GET /finance/withdrawals`，`POST /finance/withdrawals/:id/review`，`GET /finance/reconciliation[/:id]`，`GET /finance/iap`，`POST /finance/ledger/:kind/export` | 财务 |
| 运营 | `GET/POST /catalog/:kind`，`PUT /catalog/:kind/:key` | 超级管理员 |
| 举报和风险 | `GET /reports`，`POST /reports/:id/resolve`，`GET /risk/accounts` | 客服 |
| 操作日志 | `GET /audit-logs` | 超级管理员 |

- 仲裁请求提供 `outcome` 和 `reason`。`refund` 全额退款，`release` 放款，`partial` 同时提供以分计的整数 `refund_amount`。前者终态为 `refunded`，后两者终态为 `completed`。
- 提现审核发送 `status`。批准后款项保持冻结，财务可依次标记 `paying` 和 `succeeded`。标记 `rejected` 或 `failed` 时需附 `reason`，资金退回可用余额。
- 运营配置传 `{values}`。配置类型包括 `categories`、`banners`、`coupons`、`levels`、`privileges`、`tasks`、`configs`。资金导出类型为 `platform` 或 `wallet`。风险线索为最近 30 天的聚合统计。

---

## 9. 定时任务

| 任务 | 频率 | 内容 |
|---|---|---|
| 关闭超时未支付订单 / 派单 | 每分钟 | 15 分钟未支付 → cancelled / closed |
| 达人未接单自动取消 | 每分钟 | 超过接单时限 → 退款 |
| 自动确认完成 | 每 10 分钟 | `pending_confirm` 超过 48h → completed + 分账 |
| 派单到期 | 每 10 分钟 | 到期无人选中 → expired + 退款 |
| 优惠券过期 | 每天 | unused → expired |
| 注销执行 | 每天 | 冷静期结束 → 匿名化用户数据 |
| 分账 / 内购对账 | 每天 | 与微信、支付宝、App Store 账单核对 |
| 播放量回写 | 每 5 分钟 | Redis → `videos.view_count` |

---

## 10. 与技秀对比的主要改进

| 技秀的做法（逆向所见） | 本方案 |
|---|---|
| 客户端上报人脸核验结果 `isSuccess / liveRate` | 服务端向服务商查询结果，客户端只传 `biz_token` |
| 只有 iOS 版，安卓"待开发" | 推荐 Flutter / uni-app 双端同时上线 |
| `NSAllowsArbitraryLoads`，允许明文 HTTP | 全站 HTTPS，开启 ATS |
| 同时集成百度和腾讯两套人脸 SDK | 只选一家，减小包体积和合规面 |
| 主要靠付费看微信变现，引导站外私联 | 优先站内 IM + 担保下单，联系方式解锁为可选项并提示风险 |
| 标签含「上门按摩」等敏感类目 | 类目表 `allow_onsite` / `need_qualification` 控制，敏感类目不开放上门 |
