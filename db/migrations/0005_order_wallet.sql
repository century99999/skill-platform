ALTER TABLE orders ADD COLUMN buyer_deleted_at timestamptz;
ALTER TABLE orders ADD COLUMN expert_deleted_at timestamptz;
ALTER TABLE users ADD COLUMN credit_score int NOT NULL DEFAULT 100 CHECK (credit_score >= 0);
ALTER TABLE withdrawals ADD COLUMN account_info_hash text;

CREATE UNIQUE INDEX uq_payments_active_business
  ON payments (biz_type, biz_id) WHERE status IN ('created','succeeded');
CREATE UNIQUE INDEX uq_payments_channel_trade
  ON payments (channel, channel_trade_no) WHERE status = 'succeeded' AND channel_trade_no IS NOT NULL;
CREATE UNIQUE INDEX uq_user_coupons_order
  ON user_coupons (order_id) WHERE order_id IS NOT NULL;
CREATE UNIQUE INDEX uq_order_disputes_open
  ON disputes (order_id) WHERE status = 'open';

CREATE INDEX idx_order_events_timeline ON order_events (order_id, id);
CREATE INDEX idx_orders_payment_timeout ON orders (created_at) WHERE status = 'pending_payment';
CREATE INDEX idx_orders_accept_timeout ON orders (paid_at) WHERE status = 'paid';
CREATE INDEX idx_orders_confirm_timeout ON orders (finished_at) WHERE status = 'pending_confirm';
CREATE INDEX idx_withdrawals_user_date ON withdrawals (user_id, created_at DESC);

CREATE TABLE request_idempotency (
    key_hash      text PRIMARY KEY,
    request_hash  text NOT NULL,
    response      jsonb NOT NULL,
    expires_at    timestamptz NOT NULL
);
CREATE INDEX idx_request_idempotency_expiry ON request_idempotency (expires_at);

CREATE TABLE order_sos_events (
    id           bigserial PRIMARY KEY,
    order_id     bigint NOT NULL REFERENCES orders(id),
    user_id      bigint NOT NULL REFERENCES users(id),
    location     geography(Point, 4326) NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

INSERT INTO app_configs (key, value, description) VALUES
  ('order_payment_timeout_minutes', '15', '订单支付时限（分钟）'),
  ('order_accept_timeout_minutes', '30', '达人接单时限（分钟）'),
  ('order_cancel_partial_rate_bps', '8000', '开始前 24 小时内用户取消的退款比例（万分比）'),
  ('order_expert_cancel_penalty', '5', '接单后取消时达人扣减信用分'),
  ('withdraw_daily_count', '3', '每日提现次数'),
  ('withdraw_daily_max', '1000000', '每日提现上限（分）')
ON CONFLICT (key) DO NOTHING;
