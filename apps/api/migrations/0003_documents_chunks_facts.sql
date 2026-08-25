-- 文档（规格 3.1）。user_id 为冗余隔离字段，防御性校验用。
CREATE TABLE IF NOT EXISTS documents (
  id            TEXT PRIMARY KEY,
  member_id     TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL,              -- 冗余，防御性校验
  r2_key        TEXT NOT NULL,              -- users/{uid}/members/{mid}/{docid}.ext
  file_name     TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  sha256        TEXT NOT NULL,              -- 同成员内去重
  doc_type      TEXT,                       -- 规格 3.4 的 8 种（含 other）
  doc_date      TEXT,                       -- 从内容解析出的就诊日期 YYYY-MM-DD
  institution   TEXT,
  department    TEXT,
  patient_name  TEXT,                       -- 仅展示，MVP 不做校验
  summary       TEXT,
  content_md    TEXT,                       -- 全文 Markdown，检索的最终兜底
  payload       TEXT,                       -- JSON：类型专属结构化字段（第 2 层）
  parse_status  TEXT NOT NULL,              -- pending|processing|done|partial|failed|deleting
  parse_error   TEXT,
  parse_attempts INTEGER NOT NULL DEFAULT 0,
  parse_generation INTEGER NOT NULL DEFAULT 0, -- Queue 消息幂等与删除失效令牌
  parse_claimed INTEGER NOT NULL DEFAULT 0, -- 0|1，同 generation 并发投递原子租约
  deletion_requested INTEGER NOT NULL DEFAULT 0, -- 0|1，阻断 consumer 终态写入
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_member ON documents(member_id, doc_date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_docs_dedup ON documents(member_id, sha256);

-- 文档片段（与 Vectorize 一一对应，存原文用于展示引用）
CREATE TABLE IF NOT EXISTS chunks (
  id            TEXT PRIMARY KEY,           -- 同时是 Vectorize 的 vector id
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  member_id     TEXT NOT NULL,              -- 冗余，检索后二次校验
  seq           INTEGER NOT NULL,
  text          TEXT NOT NULL,
  char_start    INTEGER NOT NULL,           -- 在 content_md 中的位置，用于高亮
  char_end      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(document_id, seq);

-- 通用事实（第 3 层，趋势类问题的确定性数据源）
CREATE TABLE IF NOT EXISTS document_facts (
  id            TEXT PRIMARY KEY,
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  member_id     TEXT NOT NULL,             -- 隔离冗余字段
  category      TEXT NOT NULL,             -- lab|vital|diagnosis|medication|
                                           -- procedure|cost|appointment|other
  name          TEXT NOT NULL,             -- 原文名称："空腹血糖"
  name_norm     TEXT,                      -- 归一化键："glucose_fasting"，未命中为 null
  value_num     REAL,
  value_text    TEXT,
  unit          TEXT,
  ref_low       REAL,
  ref_high      REAL,
  abnormal_flag TEXT,                      -- high|low|normal|null
  fact_date     TEXT NOT NULL,
  source_quote  TEXT NOT NULL,             -- 原文片段，引用溯源用
  char_start    INTEGER,
  char_end      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_facts_trend ON document_facts(member_id, name_norm, fact_date);
CREATE INDEX IF NOT EXISTS idx_facts_abnormal ON document_facts(member_id, abnormal_flag, fact_date DESC);
