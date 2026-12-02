INSERT INTO cities (code, name, pinyin, province, is_hot) VALUES
  ('110100', '北京', 'beijing', '北京市', true),
  ('310100', '上海', 'shanghai', '上海市', true),
  ('440100', '广州', 'guangzhou', '广东省', true),
  ('440300', '深圳', 'shenzhen', '广东省', true),
  ('330100', '杭州', 'hangzhou', '浙江省', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO skill_categories (name, sort, allow_onsite, need_qualification)
SELECT input.*
FROM (VALUES
  ('面试辅导', 10, true, false),
  ('舞蹈教学', 20, true, false),
  ('游戏陪玩', 30, false, false),
  ('摄影服务', 40, true, false),
  ('语言陪练', 50, true, false),
  ('乐器教学', 60, true, false),
  ('健身指导', 70, true, true),
  ('美术教学', 80, true, false),
  ('家居收纳', 90, true, false),
  ('电脑教学', 100, true, false)
) AS input(name, sort, allow_onsite, need_qualification)
WHERE NOT EXISTS (
  SELECT 1 FROM skill_categories existing WHERE existing.name = input.name AND existing.parent_id IS NULL
);

INSERT INTO grade_levels (level, name, min_score, recommend_weight) VALUES (0, '新手', 0, 1)
ON CONFLICT (level) DO NOTHING;

INSERT INTO app_configs (key, value, description) VALUES
  ('order_payment_timeout_minutes', '15', '订单付款时限（分钟）'),
  ('order_accept_timeout_minutes', '30', '达人接单时限（分钟）'),
  ('order_cancel_partial_rate_bps', '8000', '接单后距离开场不足 24 小时的用户退款比例（万分比）'),
  ('withdraw_daily_count', '3', '每日提现次数'),
  ('withdraw_daily_max', '1000000', '每日提现金额上限（分）'),
  ('support_entry', 'null', '客服入口'),
  ('feature_flags', '{"contact_unlock":false,"discover":false}', '功能开关'),
  ('contact_unlock_notice', '"请优先使用站内聊天与下单。站外交易不受平台担保，也可能难以核实交易过程。"', '联系方式解锁风险提示')
ON CONFLICT (key) DO NOTHING;

UPDATE app_configs SET value = jsonb_set(value, '{contact_unlock}', 'true')
WHERE key = 'feature_flags' AND jsonb_typeof(value) = 'object';
