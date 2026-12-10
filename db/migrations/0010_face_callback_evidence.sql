ALTER TABLE identity_verifications ADD COLUMN callback_state text UNIQUE;
ALTER TABLE identity_verifications ADD COLUMN face_photo_ref text;
