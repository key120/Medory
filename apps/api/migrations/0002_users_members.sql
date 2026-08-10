-- 用户（MVP 只 seed 受信用户，架构预留多租户与第三方登录）
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,           -- uuid
  email         TEXT NOT NULL UNIQUE,       -- 存储前 lowercase 归一化
  password_hash TEXT,                       -- 可空，兼容后期纯第三方账号；PBKDF2-SHA256
  created_at    INTEGER NOT NULL
);

-- 成员档案
CREATE TABLE IF NOT EXISTS members (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,              -- 档案名称（自由字符串）
  gender        TEXT,                       -- male | female | other
  birth_date    TEXT,                       -- YYYY-MM-DD
  height_cm     REAL,
  weight_kg     REAL,
  blood_type    TEXT,                       -- A|B|AB|O
  chronic_conditions TEXT,                  -- JSON string[]
  allergies          TEXT,                  -- JSON string[]
  long_term_meds     TEXT,                  -- JSON string[]
  notes         TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_members_user ON members(user_id);
