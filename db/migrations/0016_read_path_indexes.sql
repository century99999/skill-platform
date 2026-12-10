CREATE INDEX idx_skills_online_user ON skills (user_id, id DESC) WHERE status = 'online' AND deleted_at IS NULL;
CREATE INDEX idx_users_active_city ON users (city_code, id) WHERE status = 'active' AND role = 'user';
CREATE INDEX idx_skill_media_skill_sort ON skill_media (skill_id, sort, id);
CREATE INDEX idx_banners_active_position ON banners (position, start_at, end_at, sort, id);
