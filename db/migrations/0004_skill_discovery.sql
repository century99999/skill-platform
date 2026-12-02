CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE skills ADD COLUMN deleted_at timestamptz;
ALTER TABLE content_audits ADD COLUMN superseded_at timestamptz;

CREATE UNIQUE INDEX uq_skills_primary
  ON skills (user_id) WHERE is_recommended AND deleted_at IS NULL;

CREATE INDEX idx_skills_search_title ON skills USING gin (title gin_trgm_ops)
  WHERE status = 'online' AND deleted_at IS NULL;
CREATE INDEX idx_users_search_nickname ON users USING gin (nickname gin_trgm_ops)
  WHERE status = 'active';
CREATE INDEX idx_demands_search_theme ON demands USING gin (theme gin_trgm_ops)
  WHERE status = 'open';

CREATE INDEX idx_pending_skill_review ON content_audits (biz_id, id DESC)
  WHERE biz_type = 'skill' AND machine_result = 'review' AND manual_result IS NULL AND superseded_at IS NULL;
