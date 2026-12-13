-- Keep provenance even when a local profile is renamed or replaces its avatar.
CREATE TABLE development_accounts (
  user_id bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('seed','demo'))
);
INSERT INTO development_accounts(user_id, source)
SELECT id, CASE WHEN nickname LIKE '开发测试%' THEN 'seed' ELSE 'demo' END
FROM users WHERE avatar_url LIKE 'asset://demo-avatar/%'
 OR nickname IN ('开发测试用户','开发测试达人','开发测试管理员','开发测试审核员','开发测试财务','开发测试客服')
 OR nickname ~ '^(模拟器(达人|买家) [0-9]{6}|移动端验收(达人|买家))$';
