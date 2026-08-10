-- M0 占位表：仅用于验证 D1 可达。后续里程碑的真实表在各自迁移中创建。
CREATE TABLE IF NOT EXISTS _health_check (
  id         INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL
);
INSERT INTO _health_check (id, created_at) VALUES (1, 0)
  ON CONFLICT(id) DO NOTHING;
