-- =====================================================================
-- 技能服务平台 · 数据表设计（PostgreSQL 15+ / PostGIS）
-- 按 7 个服务分组：Account / Identity / Home / Mine / User / Discover / Config
-- 约定：
--   * 金额一律用 BIGINT 存「分」，避免浮点误差
--   * 时间一律 TIMESTAMPTZ
--   * 敏感字段（身份证、手机号明文）应用层加密后存 *_enc，另存 *_hash 用于查重
--   * 状态字段用 TEXT + CHECK，便于阅读和迁移
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS postgis;

-- =====================================================================
-- 1. AccountService：账号、登录、注销
-- =====================================================================

CREATE TABLE users (
    id              BIGSERIAL PRIMARY KEY,
    phone_enc       TEXT        NOT NULL,              -- 加密后的手机号
    phone_hash      TEXT        NOT NULL UNIQUE,       -- 用于登录查找/查重
    password_hash   TEXT,                              -- argon2/bcrypt；验证码登录可为空
    nickname        TEXT        NOT NULL,
    avatar_url      TEXT,
    gender          SMALLINT    NOT NULL DEFAULT 0 CHECK (gender IN (0,1,2)), -- 0未知 1男 2女
    birthday        DATE,
    bio             TEXT,
    city_code       TEXT,
    role            TEXT        NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
    is_expert       BOOLEAN     NOT NULL DEFAULT FALSE, -- 是否已成为达人（至少一个技能审核通过）
    status          TEXT        NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','banned','deleting','deleted')),
    vip_level       SMALLINT    NOT NULL DEFAULT 0,
    vip_expires_at  TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 第三方登录（微信 / Apple）
CREATE TABLE user_oauth (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT      NOT NULL REFERENCES users(id),
    provider    TEXT        NOT NULL CHECK (provider IN ('wechat','apple')),
    open_id     TEXT        NOT NULL,
    union_id    TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (provider, open_id)
);

-- 刷新令牌（访问令牌用短期 JWT，不落库）
CREATE TABLE refresh_tokens (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT      NOT NULL REFERENCES users(id),
    token_hash  TEXT        NOT NULL UNIQUE,
    device_id   TEXT,
    expires_at  TIMESTAMPTZ NOT NULL,
    revoked_at  TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 短信验证码放 Redis（key: sms:{scene}:{phone_hash}，TTL 5 分钟，并做频控），不建表

-- 注销申请（冷静期 7~15 天，期间可撤销）
CREATE TABLE account_deletions (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users(id),
    reason        TEXT,
    status        TEXT        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','cancelled','done','rejected')),
    reject_reason TEXT,                                 -- 如：有未完成订单 / 余额未提现
    execute_at    TIMESTAMPTZ NOT NULL,                 -- 冷静期结束时间
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =====================================================================
-- 2. IdentityService：实名 + 人脸核验 + 信用
-- =====================================================================

CREATE TABLE identity_verifications (
    id              BIGSERIAL PRIMARY KEY,
    user_id         BIGINT      NOT NULL REFERENCES users(id),
    real_name_enc   TEXT        NOT NULL,
    id_card_enc     TEXT        NOT NULL,
    id_card_hash    TEXT        NOT NULL,              -- 一证只能绑一个账号
    provider        TEXT        NOT NULL CHECK (provider IN ('tencent_faceid','aliyun_cloudauth')),
    biz_token       TEXT        NOT NULL UNIQUE,       -- 服务商下发的核验流水号
    status          TEXT        NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','passed','failed','expired')),
    liveness_score  NUMERIC(5,2),                      -- 由服务端向服务商查询得到，不信任客户端
    fail_reason     TEXT,
    verified_at     TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_identity_passed_card
    ON identity_verifications (id_card_hash) WHERE status = 'passed';

-- 认证标识（实名、芝麻信用、职业资质等），用于主页展示徽章
CREATE TABLE user_certifications (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT      NOT NULL REFERENCES users(id),
    cert_type   TEXT        NOT NULL CHECK (cert_type IN ('real_name','zhima_credit','qualification')),
    title       TEXT,                                  -- 如「国家二级舞蹈教师证」
    proof_url   TEXT,                                  -- 资质证书图片（需审核）
    status      TEXT        NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','approved','rejected','expired')),
    expires_at  TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, cert_type, title)
);

-- =====================================================================
-- 3. HomeService：技能、分类、附近、派单（需求）、订单
-- =====================================================================

CREATE TABLE skill_categories (
    id          SERIAL PRIMARY KEY,
    parent_id   INT         REFERENCES skill_categories(id),
    name        TEXT        NOT NULL,                  -- 如：职业技能 > 面试辅导
    icon_url    TEXT,
    sort        INT         NOT NULL DEFAULT 0,
    need_qualification BOOLEAN NOT NULL DEFAULT FALSE, -- 该类目是否要求资质
    allow_onsite BOOLEAN    NOT NULL DEFAULT TRUE,     -- 是否允许上门（敏感类目可关闭）
    is_enabled  BOOLEAN     NOT NULL DEFAULT TRUE
);

CREATE TABLE skills (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users(id),
    category_id   INT         NOT NULL REFERENCES skill_categories(id),
    title         TEXT        NOT NULL,
    description   TEXT        NOT NULL,
    price         BIGINT      NOT NULL CHECK (price > 0),     -- 分
    price_unit    TEXT        NOT NULL CHECK (price_unit IN ('hour','session','day')),
    service_modes TEXT[]      NOT NULL,                       -- {'online','onsite','at_store'}
    service_radius_km INT,                                    -- 上门服务半径
    status        TEXT        NOT NULL DEFAULT 'reviewing'
                  CHECK (status IN ('draft','reviewing','online','offline','rejected')),
    reject_reason TEXT,
    is_recommended BOOLEAN    NOT NULL DEFAULT FALSE,         -- 达人自设的主推技能
    order_count   INT         NOT NULL DEFAULT 0,
    rating_avg    NUMERIC(3,2) NOT NULL DEFAULT 0,
    rating_count  INT         NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_skills_category_status ON skills (category_id, status);
CREATE INDEX idx_skills_user ON skills (user_id);

CREATE TABLE skill_media (
    id         BIGSERIAL PRIMARY KEY,
    skill_id   BIGINT  NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    media_type TEXT    NOT NULL CHECK (media_type IN ('image','video')),
    url        TEXT    NOT NULL,
    sort       INT     NOT NULL DEFAULT 0
);

-- 用户最近位置（附近的人 / 附近技能）
CREATE TABLE user_locations (
    user_id     BIGINT PRIMARY KEY REFERENCES users(id),
    location    GEOGRAPHY(Point, 4326) NOT NULL,
    city_code   TEXT,
    hide_distance BOOLEAN NOT NULL DEFAULT FALSE,      -- 隐私：只显示城市不显示距离
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_user_locations_geo ON user_locations USING GIST (location);

-- 派单（用户发布需求，达人报名）
CREATE TABLE demands (
    id              BIGSERIAL PRIMARY KEY,
    demand_no       TEXT        NOT NULL UNIQUE,
    publisher_id    BIGINT      NOT NULL REFERENCES users(id),
    category_id     INT         NOT NULL REFERENCES skill_categories(id),
    theme           TEXT        NOT NULL,
    description     TEXT,
    gender_pref     SMALLINT    NOT NULL DEFAULT 0 CHECK (gender_pref IN (0,1,2)),
    is_anonymous    BOOLEAN     NOT NULL DEFAULT FALSE,
    service_mode    TEXT        NOT NULL CHECK (service_mode IN ('online','onsite','at_store')),
    meeting_time    TIMESTAMPTZ NOT NULL,
    address         TEXT,
    location        GEOGRAPHY(Point, 4326),
    budget          BIGINT      NOT NULL CHECK (budget > 0),   -- 分，发布时预付（担保）
    status          TEXT        NOT NULL DEFAULT 'pending_payment'
                    CHECK (status IN ('pending_payment','open','chosen','closed','expired','completed')),
    close_reason    TEXT,
    expires_at      TIMESTAMPTZ NOT NULL,              -- 到期无人选中自动关闭并退款
    like_count      INT         NOT NULL DEFAULT 0,
    apply_count     INT         NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_demands_open_geo ON demands USING GIST (location) WHERE status = 'open';

CREATE TABLE demand_applications (
    id          BIGSERIAL PRIMARY KEY,
    demand_id   BIGINT      NOT NULL REFERENCES demands(id),
    expert_id   BIGINT      NOT NULL REFERENCES users(id),
    message     TEXT,                                  -- 报名留言
    quote       BIGINT,                                -- 可选：达人报价（分）
    status      TEXT        NOT NULL DEFAULT 'applied'
                CHECK (status IN ('applied','withdrawn','chosen','rejected')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (demand_id, expert_id)
);

CREATE TABLE demand_likes (
    demand_id  BIGINT NOT NULL REFERENCES demands(id),
    user_id    BIGINT NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (demand_id, user_id)
);

-- 订单：技能直约 或 派单选中后生成，统一走这张表
CREATE TABLE orders (
    id                 BIGSERIAL PRIMARY KEY,
    order_no           TEXT        NOT NULL UNIQUE,
    source             TEXT        NOT NULL CHECK (source IN ('skill','demand')),
    skill_id           BIGINT      REFERENCES skills(id),
    demand_id          BIGINT      REFERENCES demands(id),
    buyer_id           BIGINT      NOT NULL REFERENCES users(id),
    expert_id          BIGINT      NOT NULL REFERENCES users(id),
    service_mode       TEXT        NOT NULL CHECK (service_mode IN ('online','onsite','at_store')),
    quantity           INT         NOT NULL DEFAULT 1,
    unit_price         BIGINT      NOT NULL,
    trip_fee           BIGINT      NOT NULL DEFAULT 0, -- 上门往返车费（按距离计算）
    coupon_discount    BIGINT      NOT NULL DEFAULT 0,
    total_amount       BIGINT      NOT NULL,           -- 用户实付
    platform_fee_rate  NUMERIC(5,4) NOT NULL,          -- 下单时快照抽成比例，如 0.2000
    platform_fee       BIGINT      NOT NULL DEFAULT 0,
    expert_income      BIGINT      NOT NULL DEFAULT 0,
    service_start_at   TIMESTAMPTZ NOT NULL,
    service_address    TEXT,
    service_location   GEOGRAPHY(Point, 4326),
    status             TEXT        NOT NULL DEFAULT 'pending_payment'
                       CHECK (status IN ('pending_payment','paid','accepted','in_service',
                                         'pending_confirm','completed','cancelled',
                                         'refunding','refunded','disputed')),
    cancel_reason      TEXT,
    paid_at            TIMESTAMPTZ,
    accepted_at        TIMESTAMPTZ,
    started_at         TIMESTAMPTZ,                    -- 双方见面签到
    finished_at        TIMESTAMPTZ,                    -- 达人点完成
    confirmed_at       TIMESTAMPTZ,                    -- 用户确认或超时自动确认
    settled_at         TIMESTAMPTZ,                    -- 分账到达人
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((source = 'skill' AND skill_id IS NOT NULL) OR (source = 'demand' AND demand_id IS NOT NULL))
);
CREATE INDEX idx_orders_buyer  ON orders (buyer_id, created_at DESC);
CREATE INDEX idx_orders_expert ON orders (expert_id, created_at DESC);

-- 订单状态变更日志（审计 + 纠纷取证）
CREATE TABLE order_events (
    id          BIGSERIAL PRIMARY KEY,
    order_id    BIGINT      NOT NULL REFERENCES orders(id),
    from_status TEXT,
    to_status   TEXT        NOT NULL,
    actor_id    BIGINT,                                -- NULL 表示系统
    note        TEXT,
    location    GEOGRAPHY(Point, 4326),                -- 签到/完成时的位置
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 支付单：一笔订单/派单预付/充值都生成一条
CREATE TABLE payments (
    id              BIGSERIAL PRIMARY KEY,
    payment_no      TEXT        NOT NULL UNIQUE,
    user_id         BIGINT      NOT NULL REFERENCES users(id),
    biz_type        TEXT        NOT NULL CHECK (biz_type IN ('order','demand','vip')),
    biz_id          BIGINT      NOT NULL,
    channel         TEXT        NOT NULL CHECK (channel IN ('balance','wechat','alipay')),
    amount          BIGINT      NOT NULL,
    status          TEXT        NOT NULL DEFAULT 'created'
                    CHECK (status IN ('created','succeeded','failed','closed')),
    channel_trade_no TEXT,                             -- 微信/支付宝交易号
    profit_sharing  BOOLEAN     NOT NULL DEFAULT TRUE, -- 是否走分账（担保交易）
    paid_at         TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE refunds (
    id              BIGSERIAL PRIMARY KEY,
    refund_no       TEXT        NOT NULL UNIQUE,
    payment_id      BIGINT      NOT NULL REFERENCES payments(id),
    amount          BIGINT      NOT NULL,
    reason          TEXT,
    status          TEXT        NOT NULL DEFAULT 'processing'
                    CHECK (status IN ('processing','succeeded','failed')),
    channel_refund_no TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE reviews (
    id          BIGSERIAL PRIMARY KEY,
    order_id    BIGINT      NOT NULL UNIQUE REFERENCES orders(id),
    reviewer_id BIGINT      NOT NULL REFERENCES users(id),
    expert_id   BIGINT      NOT NULL REFERENCES users(id),
    skill_id    BIGINT      REFERENCES skills(id),
    rating      SMALLINT    NOT NULL CHECK (rating BETWEEN 1 AND 5),
    content     TEXT,
    images      TEXT[],
    is_anonymous BOOLEAN    NOT NULL DEFAULT FALSE,
    reply       TEXT,                                  -- 达人回复
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 纠纷 / 申诉（订单进入 disputed 时创建，后台仲裁）
CREATE TABLE disputes (
    id          BIGSERIAL PRIMARY KEY,
    order_id    BIGINT      NOT NULL REFERENCES orders(id),
    opener_id   BIGINT      NOT NULL REFERENCES users(id),
    reason      TEXT        NOT NULL,
    evidence    TEXT[],
    status      TEXT        NOT NULL DEFAULT 'open'
                CHECK (status IN ('open','resolved_refund','resolved_release','resolved_partial')),
    resolution  TEXT,
    resolved_by BIGINT      REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =====================================================================
-- 4. MineService：钱包、虚拟币、提现、优惠券、等级、联系方式解锁
-- =====================================================================

CREATE TABLE wallets (
    user_id         BIGINT PRIMARY KEY REFERENCES users(id),
    balance         BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),        -- 可提现余额（服务收入、退款）
    frozen          BIGINT NOT NULL DEFAULT 0 CHECK (frozen >= 0),         -- 提现中冻结
    coin_balance    BIGINT NOT NULL DEFAULT 0 CHECK (coin_balance >= 0),   -- 虚拟币（不可提现）
    version         INT    NOT NULL DEFAULT 0,                             -- 乐观锁
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 资金流水：每一笔变动一条，只增不改
CREATE TABLE wallet_ledger (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users(id),
    account       TEXT        NOT NULL CHECK (account IN ('balance','frozen','coin')),
    change        BIGINT      NOT NULL,                -- 正数入账，负数出账
    balance_after BIGINT      NOT NULL,
    purpose       TEXT        NOT NULL CHECK (purpose IN (
                    'order_income','order_refund','withdraw_freeze','withdraw_success',
                    'withdraw_fail_unfreeze','coin_recharge','coin_spend_contact',
                    'coin_spend_props','pay_with_balance','admin_adjust')),
    biz_type      TEXT,
    biz_id        BIGINT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (purpose, biz_type, biz_id, account)        -- 幂等：同一业务不重复记账
);
CREATE INDEX idx_ledger_user ON wallet_ledger (user_id, created_at DESC);

CREATE TABLE withdrawals (
    id              BIGSERIAL PRIMARY KEY,
    withdraw_no     TEXT        NOT NULL UNIQUE,
    user_id         BIGINT      NOT NULL REFERENCES users(id),
    amount          BIGINT      NOT NULL CHECK (amount > 0),
    service_charge  BIGINT      NOT NULL DEFAULT 0,
    actual_amount   BIGINT      NOT NULL,
    channel         TEXT        NOT NULL CHECK (channel IN ('wechat','alipay','bank')),
    account_info_enc TEXT       NOT NULL,
    status          TEXT        NOT NULL DEFAULT 'reviewing'
                    CHECK (status IN ('reviewing','approved','paying','succeeded','failed','rejected')),
    reject_reason   TEXT,
    reviewed_by     BIGINT      REFERENCES users(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at     TIMESTAMPTZ
);

-- 虚拟币商品（与 App Store 内购商品一一对应）
CREATE TABLE coin_products (
    id              SERIAL PRIMARY KEY,
    iap_product_id  TEXT    NOT NULL UNIQUE,           -- com.xxx.coin.60
    name            TEXT    NOT NULL,
    coin_amount     BIGINT  NOT NULL,
    bonus_coin      BIGINT  NOT NULL DEFAULT 0,        -- 赠送
    price_cny       BIGINT  NOT NULL,                  -- 分，仅展示，以苹果为准
    platform        TEXT    NOT NULL CHECK (platform IN ('ios','android')),
    is_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
    sort            INT     NOT NULL DEFAULT 0
);

-- 苹果 / 安卓内购交易（服务端校验 + App Store Server Notifications）
CREATE TABLE iap_transactions (
    id                      BIGSERIAL PRIMARY KEY,
    user_id                 BIGINT      NOT NULL REFERENCES users(id),
    platform                TEXT        NOT NULL CHECK (platform IN ('ios','android')),
    product_id              TEXT        NOT NULL,
    transaction_id          TEXT        NOT NULL UNIQUE,   -- 防重放
    original_transaction_id TEXT,
    product_type            TEXT        NOT NULL CHECK (product_type IN ('coin','vip_subscription')),
    status                  TEXT        NOT NULL CHECK (status IN ('verified','refunded','revoked')),
    purchased_at            TIMESTAMPTZ NOT NULL,
    expires_at              TIMESTAMPTZ,                   -- 订阅类
    raw_payload             JSONB,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 付费查看联系方式（解锁记录）
CREATE TABLE contact_unlocks (
    id          BIGSERIAL PRIMARY KEY,
    viewer_id   BIGINT      NOT NULL REFERENCES users(id),
    target_id   BIGINT      NOT NULL REFERENCES users(id),
    coin_cost   BIGINT      NOT NULL,                  -- VIP 免费时为 0
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (viewer_id, target_id)
);

-- 达人设置的对外联系方式（是否开放付费查看由达人决定）
CREATE TABLE user_contacts (
    user_id       BIGINT PRIMARY KEY REFERENCES users(id),
    wechat_enc    TEXT,
    is_open       BOOLEAN NOT NULL DEFAULT FALSE,
    unlock_price  BIGINT  NOT NULL DEFAULT 0,          -- 虚拟币
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE coupon_templates (
    id              SERIAL PRIMARY KEY,
    name            TEXT    NOT NULL,
    coupon_type     TEXT    NOT NULL CHECK (coupon_type IN ('fixed','percent')),
    value           BIGINT  NOT NULL,                  -- fixed: 分；percent: 万分比
    min_amount      BIGINT  NOT NULL DEFAULT 0,
    category_id     INT     REFERENCES skill_categories(id),
    valid_days      INT     NOT NULL,
    total_quota     INT,
    is_enabled      BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE user_coupons (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT      NOT NULL REFERENCES users(id),
    template_id INT         NOT NULL REFERENCES coupon_templates(id),
    status      TEXT        NOT NULL DEFAULT 'unused' CHECK (status IN ('unused','locked','used','expired')),
    order_id    BIGINT      REFERENCES orders(id),
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 等级体系
CREATE TABLE grade_levels (
    level           SMALLINT PRIMARY KEY,
    name            TEXT    NOT NULL,
    min_score       INT     NOT NULL,
    recommend_weight NUMERIC(4,2) NOT NULL DEFAULT 1.0 -- 影响推荐排序
);

CREATE TABLE grade_privileges (
    id          SERIAL PRIMARY KEY,
    min_level   SMALLINT NOT NULL REFERENCES grade_levels(level),
    name        TEXT     NOT NULL,
    content     TEXT,
    icon_url    TEXT,
    privilege_key TEXT   NOT NULL                       -- 如 free_contact_unlock_per_day
);

CREATE TABLE grade_tasks (
    id          SERIAL PRIMARY KEY,
    task_key    TEXT    NOT NULL UNIQUE,               -- complete_profile / first_order / ...
    name        TEXT    NOT NULL,
    score       INT     NOT NULL,
    repeatable  BOOLEAN NOT NULL DEFAULT FALSE,
    jump_url    TEXT
);

CREATE TABLE user_grades (
    user_id     BIGINT PRIMARY KEY REFERENCES users(id),
    score       INT      NOT NULL DEFAULT 0,
    level       SMALLINT NOT NULL DEFAULT 0 REFERENCES grade_levels(level),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE user_task_records (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT  NOT NULL REFERENCES users(id),
    task_id     INT     NOT NULL REFERENCES grade_tasks(id),
    score       INT     NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =====================================================================
-- 5. UserService：关注、拉黑、举报、访客、设置
-- =====================================================================

CREATE TABLE follows (
    follower_id BIGINT NOT NULL REFERENCES users(id),
    followee_id BIGINT NOT NULL REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (follower_id, followee_id),
    CHECK (follower_id <> followee_id)
);
CREATE INDEX idx_follows_followee ON follows (followee_id);

CREATE TABLE blocks (
    blocker_id  BIGINT NOT NULL REFERENCES users(id),
    blocked_id  BIGINT NOT NULL REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE report_reasons (
    id      SERIAL PRIMARY KEY,
    name    TEXT    NOT NULL,                          -- 色情低俗 / 诈骗 / 线下违规服务 / ...
    severity SMALLINT NOT NULL DEFAULT 1,
    sort    INT     NOT NULL DEFAULT 0
);

CREATE TABLE reports (
    id           BIGSERIAL PRIMARY KEY,
    reporter_id  BIGINT      NOT NULL REFERENCES users(id),
    target_type  TEXT        NOT NULL CHECK (target_type IN ('user','skill','demand','video','comment','message')),
    target_id    BIGINT      NOT NULL,
    reason_id    INT         NOT NULL REFERENCES report_reasons(id),
    content      TEXT,
    images       TEXT[],
    status       TEXT        NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','valid','invalid')),
    handle_result TEXT,
    handled_by   BIGINT      REFERENCES users(id),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE profile_visits (
    id          BIGSERIAL PRIMARY KEY,
    visitor_id  BIGINT      NOT NULL REFERENCES users(id),
    owner_id    BIGINT      NOT NULL REFERENCES users(id),
    visited_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_visits_owner ON profile_visits (owner_id, visited_at DESC);

CREATE TABLE user_settings (
    user_id             BIGINT PRIMARY KEY REFERENCES users(id),
    notify_order        BOOLEAN NOT NULL DEFAULT TRUE,
    notify_message      BOOLEAN NOT NULL DEFAULT TRUE,
    notify_interaction  BOOLEAN NOT NULL DEFAULT TRUE,  -- 点赞/评论/关注
    notify_marketing    BOOLEAN NOT NULL DEFAULT FALSE,
    hide_from_nearby    BOOLEAN NOT NULL DEFAULT FALSE,
    hide_visit_trace    BOOLEAN NOT NULL DEFAULT FALSE, -- 访问别人不留痕（可做 VIP 特权）
    allow_stranger_msg  BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =====================================================================
-- 6. DiscoverService：短视频 / 动态
-- =====================================================================

CREATE TABLE videos (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users(id),
    skill_id      BIGINT      REFERENCES skills(id),   -- 关联技能，视频即广告位
    vod_file_id   TEXT        NOT NULL,                -- 云点播 fileId
    cover_url     TEXT        NOT NULL,
    play_url      TEXT,
    duration_sec  INT,
    caption       TEXT,
    city_code     TEXT,
    location      GEOGRAPHY(Point, 4326),
    audit_status  TEXT        NOT NULL DEFAULT 'reviewing'
                  CHECK (audit_status IN ('reviewing','approved','rejected')),
    visibility    TEXT        NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','followers','private')),
    like_count    INT         NOT NULL DEFAULT 0,
    comment_count INT         NOT NULL DEFAULT 0,
    share_count   INT         NOT NULL DEFAULT 0,
    view_count    BIGINT      NOT NULL DEFAULT 0,
    is_deleted    BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_videos_city ON videos (city_code, created_at DESC) WHERE audit_status = 'approved' AND NOT is_deleted;
CREATE INDEX idx_videos_user ON videos (user_id, created_at DESC);

CREATE TABLE video_likes (
    video_id   BIGINT NOT NULL REFERENCES videos(id),
    user_id    BIGINT NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (video_id, user_id)
);

CREATE TABLE video_comments (
    id           BIGSERIAL PRIMARY KEY,
    video_id     BIGINT      NOT NULL REFERENCES videos(id),
    user_id      BIGINT      NOT NULL REFERENCES users(id),
    parent_id    BIGINT      REFERENCES video_comments(id), -- 回复
    reply_to_uid BIGINT      REFERENCES users(id),
    content      TEXT        NOT NULL,
    audit_status TEXT        NOT NULL DEFAULT 'approved' CHECK (audit_status IN ('reviewing','approved','rejected')),
    is_deleted   BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_comments_video ON video_comments (video_id, created_at);
-- 播放量建议先写 Redis 计数，定时批量回写 videos.view_count，不单独建明细表

-- =====================================================================
-- 7. ConfigService：全局配置、城市、审核、版本、反馈
-- =====================================================================

CREATE TABLE app_configs (
    key         TEXT PRIMARY KEY,                      -- platform_fee_rate / min_withdraw / ...
    value       JSONB       NOT NULL,
    description TEXT,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE cities (
    code        TEXT PRIMARY KEY,                      -- 国标行政区划代码
    name        TEXT    NOT NULL,
    pinyin      TEXT    NOT NULL,
    province    TEXT    NOT NULL,
    is_hot      BOOLEAN NOT NULL DEFAULT FALSE,
    is_open     BOOLEAN NOT NULL DEFAULT TRUE          -- 是否已开城
);

-- 统一内容审核记录（图片 / 文本 / 视频），机审 + 人审
CREATE TABLE content_audits (
    id            BIGSERIAL PRIMARY KEY,
    biz_type      TEXT        NOT NULL CHECK (biz_type IN ('avatar','skill','demand','video','comment','certification','nickname','bio')),
    biz_id        BIGINT      NOT NULL,
    content_type  TEXT        NOT NULL CHECK (content_type IN ('image','text','video')),
    content_ref   TEXT        NOT NULL,                -- URL 或文本
    machine_result TEXT       CHECK (machine_result IN ('pass','review','block')),
    machine_labels JSONB,
    manual_result TEXT        CHECK (manual_result IN ('pass','block')),
    auditor_id    BIGINT      REFERENCES users(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    audited_at    TIMESTAMPTZ
);
CREATE INDEX idx_audits_pending ON content_audits (created_at) WHERE manual_result IS NULL AND machine_result = 'review';

CREATE TABLE app_versions (
    id            SERIAL PRIMARY KEY,
    platform      TEXT    NOT NULL CHECK (platform IN ('ios','android')),
    version       TEXT    NOT NULL,
    build         INT     NOT NULL,
    force_update  BOOLEAN NOT NULL DEFAULT FALSE,
    download_url  TEXT,
    release_notes TEXT,
    released_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (platform, build)
);

CREATE TABLE banners (
    id          SERIAL PRIMARY KEY,
    position    TEXT    NOT NULL CHECK (position IN ('home_top','discover_top','popup')),
    image_url   TEXT    NOT NULL,
    jump_url    TEXT,
    city_code   TEXT,                                  -- NULL 表示全国
    start_at    TIMESTAMPTZ NOT NULL,
    end_at      TIMESTAMPTZ NOT NULL,
    sort        INT     NOT NULL DEFAULT 0
);

CREATE TABLE feedbacks (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT      REFERENCES users(id),
    category    TEXT        NOT NULL,
    content     TEXT        NOT NULL,
    images      TEXT[],
    contact     TEXT,
    status      TEXT        NOT NULL DEFAULT 'new' CHECK (status IN ('new','processing','closed')),
    reply       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 初始配置示例
INSERT INTO app_configs (key, value, description) VALUES
  ('platform_fee_rate',      '0.20',  '订单默认抽成比例'),
  ('min_withdraw',           '1000',  '最低提现金额（分）'),
  ('withdraw_fee_rate',      '0.006', '提现手续费率'),
  ('order_auto_confirm_hours','48',   '达人完成后用户未确认，自动确认时长'),
  ('demand_expire_hours',    '72',    '派单无人选中自动关闭时长'),
  ('trip_fee_per_km',        '200',   '上门车费单价（分/公里，往返计）');
