CREATE TABLE platform_income_ledger (
  order_id bigint PRIMARY KEY REFERENCES orders(id),
  amount bigint NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO platform_income_ledger (order_id, amount, created_at)
SELECT id, platform_fee, coalesce(settled_at, confirmed_at, updated_at)
FROM orders WHERE platform_fee > 0 AND status IN ('completed', 'refunded')
ON CONFLICT (order_id) DO NOTHING;

ALTER TABLE order_events ADD COLUMN event_kind text;
ALTER TABLE order_events ADD COLUMN refund_amount bigint CHECK (refund_amount >= 0);

CREATE TABLE admin_accounts (
  user_id bigint PRIMARY KEY REFERENCES users(id),
  username text NOT NULL UNIQUE CHECK (username = lower(username)),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('super_admin','reviewer','finance','support')),
  enabled boolean NOT NULL DEFAULT true
);

CREATE TABLE admin_sessions (
  id bigserial PRIMARY KEY,
  admin_id bigint NOT NULL REFERENCES admin_accounts(user_id),
  token_hash text UNIQUE NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_audit_logs (
  id bigserial PRIMARY KEY,
  admin_id bigint NOT NULL REFERENCES admin_accounts(user_id),
  action text NOT NULL,
  resource text NOT NULL,
  target_id text NOT NULL,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_admin_audit_actor ON admin_audit_logs (admin_id, id DESC);
CREATE INDEX idx_disputes_status ON disputes (status, id DESC);
