ALTER TABLE content_audits ADD COLUMN submission_key text UNIQUE;
ALTER TABLE content_audits DROP CONSTRAINT content_audits_biz_type_check;
ALTER TABLE content_audits ADD CONSTRAINT content_audits_biz_type_check CHECK (
  biz_type IN ('avatar','skill','demand','video','comment','certification','nickname','bio','upload','submission')
);
