ALTER TABLE users ADD COLUMN profile_initialized_at timestamptz;

CREATE UNIQUE INDEX uq_account_deletions_pending
  ON account_deletions (user_id) WHERE status = 'pending';

CREATE INDEX idx_account_deletions_due
  ON account_deletions (execute_at) WHERE status = 'pending';

ALTER TABLE content_audits DROP CONSTRAINT content_audits_biz_type_check;
ALTER TABLE content_audits ADD CONSTRAINT content_audits_biz_type_check CHECK (
  biz_type IN ('avatar','skill','demand','video','comment','certification','nickname','bio','upload')
);

INSERT INTO app_configs (key, value, description) VALUES
  ('support_entry', 'null', '客服入口'),
  ('feature_flags', '{"contact_unlock":false,"discover":false}', '功能开关'),
  ('contact_unlock_notice', '"请优先使用站内聊天与下单。站外交易不受平台担保，也可能难以核实交易过程。"', '联系方式解锁风险提示'),
  ('agreements', '{
    "user":{"title":"用户协议","url":null},
    "privacy":{"title":"隐私政策","url":null},
    "expert":{"title":"达人服务协议","url":null},
    "coin":{"title":"虚拟币规则","url":null}
  }', '客户端协议入口')
ON CONFLICT (key) DO NOTHING;
