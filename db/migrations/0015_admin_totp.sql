ALTER TABLE admin_accounts
  ADD COLUMN totp_secret_enc text,
  ADD COLUMN last_totp_step bigint CHECK (last_totp_step >= 0);

ALTER TABLE admin_sessions ADD COLUMN mfa_verified_at timestamptz;
