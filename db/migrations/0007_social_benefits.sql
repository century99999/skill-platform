ALTER TABLE wallets DROP CONSTRAINT wallets_coin_balance_check;
ALTER TABLE wallet_ledger DROP CONSTRAINT wallet_ledger_purpose_check;
ALTER TABLE wallet_ledger ADD CHECK (purpose IN (
  'order_income','order_refund','withdraw_freeze','withdraw_success','withdraw_fail_unfreeze',
  'coin_recharge','coin_spend_contact','coin_spend_props','coin_refund','pay_with_balance','admin_adjust'
));
ALTER TABLE user_settings ADD COLUMN record_profile_visits boolean NOT NULL DEFAULT true;
ALTER TABLE contact_unlocks ADD COLUMN used_vip boolean NOT NULL DEFAULT false;
CREATE INDEX idx_contact_vip_usage ON contact_unlocks (viewer_id, created_at) WHERE used_vip;

ALTER TABLE iap_transactions ADD COLUMN credited_coins bigint NOT NULL DEFAULT 0;
ALTER TABLE iap_transactions ADD COLUMN granted_vip_level smallint;
CREATE INDEX idx_iap_active_subscription ON iap_transactions (user_id, expires_at)
  WHERE product_type = 'vip_subscription' AND status = 'verified';

CREATE TABLE iap_refund_notices (
  transaction_id text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vip_plans (
  id serial PRIMARY KEY,
  product_id text UNIQUE NOT NULL,
  name text NOT NULL,
  vip_level smallint NOT NULL CHECK (vip_level > 0),
  duration_days integer NOT NULL CHECK (duration_days > 0),
  price_cny bigint NOT NULL CHECK (price_cny >= 0),
  daily_contact_unlocks integer NOT NULL CHECK (daily_contact_unlocks >= 0),
  is_enabled boolean NOT NULL DEFAULT true
);

ALTER TABLE user_task_records ADD COLUMN event_key text;
CREATE UNIQUE INDEX uq_grade_task_event ON user_task_records (user_id, task_id, event_key);

INSERT INTO grade_levels (level, name, min_score, recommend_weight) VALUES
  (0, '新手', 0, 1.00), (1, '进阶', 50, 1.05), (2, '达人+', 200, 1.10)
ON CONFLICT (level) DO NOTHING;
INSERT INTO grade_tasks (task_key, name, score, repeatable, jump_url) VALUES
  ('complete_profile', '完善资料', 10, false, '/account/profile/init'),
  ('first_order', '完成首单', 40, false, '/orders')
ON CONFLICT (task_key) DO NOTHING;

INSERT INTO coin_products (iap_product_id, name, coin_amount, bonus_coin, price_cny, platform, sort) VALUES
  ('com.skillplatform.coin.60', '60 虚拟币', 60, 0, 600, 'ios', 1),
  ('com.skillplatform.coin.300', '300 虚拟币', 300, 20, 3000, 'ios', 2)
ON CONFLICT (iap_product_id) DO NOTHING;
INSERT INTO vip_plans (product_id, name, vip_level, duration_days, price_cny, daily_contact_unlocks) VALUES
  ('com.skillplatform.vip.month', '月度会员', 1, 30, 1800, 1)
ON CONFLICT (product_id) DO NOTHING;

INSERT INTO report_reasons (name, severity, sort)
SELECT incoming.name, incoming.severity, incoming.sort
FROM (VALUES ('垃圾信息', 1, 10), ('诈骗或交易风险', 3, 20), ('不当内容', 2, 30), ('其他', 1, 40)) incoming(name, severity, sort)
WHERE NOT EXISTS (SELECT 1 FROM report_reasons rr WHERE rr.name = incoming.name);

INSERT INTO app_configs (key, value, description) VALUES
  ('vip_default_contact_unlocks', '1', '未绑定套餐的有效会员每日免费解锁次数')
ON CONFLICT (key) DO NOTHING;

WITH eligible AS (
  SELECT u.id AS user_id, t.id AS task_id, t.score, 'profile' AS event_key
  FROM users u CROSS JOIN grade_tasks t
  WHERE u.profile_initialized_at IS NOT NULL AND u.status = 'active' AND t.task_key = 'complete_profile'
  UNION ALL
  SELECT p.user_id, t.id, t.score, min(p.order_id)::text
  FROM (
    SELECT buyer_id AS user_id, id AS order_id FROM orders WHERE status = 'completed'
    UNION ALL
    SELECT expert_id, id FROM orders WHERE status = 'completed'
  ) p JOIN users u ON u.id = p.user_id AND u.status = 'active'
  CROSS JOIN grade_tasks t WHERE t.task_key = 'first_order'
  GROUP BY p.user_id, t.id, t.score
), awarded AS (
  INSERT INTO user_task_records (user_id, task_id, score, event_key)
  SELECT e.user_id, e.task_id, e.score, e.event_key FROM eligible e
  WHERE NOT EXISTS (SELECT 1 FROM user_task_records r WHERE r.user_id = e.user_id AND r.task_id = e.task_id)
  ON CONFLICT (user_id, task_id, event_key) DO NOTHING
  RETURNING user_id, score
), totals AS (
  SELECT user_id, sum(score)::int AS score FROM awarded GROUP BY user_id
)
INSERT INTO user_grades (user_id, score, level)
SELECT t.user_id, t.score, (SELECT level FROM grade_levels WHERE min_score <= t.score ORDER BY min_score DESC, level DESC LIMIT 1)
FROM totals t
ON CONFLICT (user_id) DO UPDATE SET
  score = user_grades.score + excluded.score,
  level = (SELECT level FROM grade_levels WHERE min_score <= user_grades.score + excluded.score ORDER BY min_score DESC, level DESC LIMIT 1);
