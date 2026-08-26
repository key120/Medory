-- 会话（规格 3.1）。user_id 为冗余隔离字段，防御性校验用。
CREATE TABLE IF NOT EXISTS conversations (
  id            TEXT PRIMARY KEY,
  member_id     TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL,              -- 冗余，防御性校验
  title         TEXT NOT NULL,              -- 首轮提问生成的会话标题
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL            -- 每次追加消息后刷新，列表按它倒序
);
CREATE INDEX IF NOT EXISTS idx_conversations_member ON conversations(member_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);

-- 会话消息。member_id 是冗余隔离字段，由可信 URL 上下文写入并在查询时二次校验；
-- 按现有 schema 约定（documents.user_id / chunks.member_id 同理）不设外键，
-- 级联删除只靠 conversation_id 这一条真实归属链。
CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  member_id       TEXT NOT NULL,            -- 冗余，检索与读取后二次校验
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content         TEXT NOT NULL,            -- 用户提问原文 / 助手回答 Markdown
  citations       TEXT NOT NULL DEFAULT '[]', -- JSON 数组：引用溯源（chunk / document 定位）
  model           TEXT,                     -- 仅 assistant 消息记录，用户消息为 null
  token_usage     TEXT,                     -- JSON：本轮 token 用量，缺失为 null
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_member_created ON messages(member_id, created_at);
