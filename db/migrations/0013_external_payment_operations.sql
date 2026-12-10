ALTER TABLE payments ADD COLUMN expires_at timestamptz;
ALTER TABLE payments ADD COLUMN channel_mode text NOT NULL DEFAULT 'mock'
  CHECK (channel_mode IN ('mock', 'live', 'internal'));
UPDATE payments SET channel_mode = 'internal' WHERE channel = 'balance';

CREATE TABLE merchant_recipients (
  user_id bigint NOT NULL REFERENCES users(id),
  channel text NOT NULL CHECK (channel IN ('wechat', 'alipay')),
  account_type text NOT NULL CHECK (account_type IN ('MERCHANT_ID', 'PERSONAL_OPENID', 'userId')),
  account_enc text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  validated_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, channel),
  CHECK ((channel = 'alipay') = (account_type = 'userId'))
);

CREATE TABLE external_payment_operations (
  operation_no text PRIMARY KEY,
  payment_id bigint NOT NULL REFERENCES payments(id),
  kind text NOT NULL CHECK (kind IN ('refund', 'split')),
  order_id bigint REFERENCES orders(id),
  refund_no text REFERENCES refunds(refund_no),
  expert_amount bigint CHECK (expert_amount >= 0),
  platform_amount bigint CHECK (platform_amount >= 0),
  receiver_type text,
  receiver_enc text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'succeeded', 'manual')),
  provider_ref text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'refund') = (refund_no IS NOT NULL)),
  CHECK ((kind = 'split') = (expert_amount IS NOT NULL AND platform_amount IS NOT NULL)),
  CHECK (kind <> 'split' OR order_id IS NOT NULL),
  CHECK (expert_amount IS NULL OR expert_amount = 0 OR (receiver_enc IS NOT NULL AND receiver_type IS NOT NULL))
);
CREATE UNIQUE INDEX external_payment_operation_refund ON external_payment_operations(refund_no) WHERE refund_no IS NOT NULL;
CREATE UNIQUE INDEX external_payment_operation_split ON external_payment_operations(order_id) WHERE kind = 'split';
CREATE INDEX external_payment_operation_due ON external_payment_operations(next_attempt_at) WHERE status = 'pending';

CREATE TABLE external_refund_notices (
  channel text NOT NULL CHECK (channel IN ('wechat', 'alipay')),
  refund_no text NOT NULL,
  payment_id bigint NOT NULL REFERENCES payments(id),
  channel_trade_no text NOT NULL,
  amount bigint CHECK (amount > 0),
  channel_refund_no text,
  state text NOT NULL CHECK (state IN ('succeeded', 'failed', 'query')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel, refund_no, state)
);
