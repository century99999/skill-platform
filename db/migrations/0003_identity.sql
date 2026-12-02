CREATE INDEX idx_identity_user_recent
  ON identity_verifications (user_id, created_at DESC, id DESC);

CREATE UNIQUE INDEX uq_identity_passed_user
  ON identity_verifications (user_id) WHERE status = 'passed';
