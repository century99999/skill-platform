CREATE TABLE push_outbox (
  event_key text PRIMARY KEY,
  user_id bigint REFERENCES users (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('order', 'demand_application', 'message', 'support_sos')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'skipped', 'failed')),
  cid text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_try_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((user_id IS NULL) = (kind = 'support_sos'))
);
CREATE INDEX push_outbox_due ON push_outbox (next_try_at, event_key) WHERE status = 'pending';
