import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  // 先删子表再删父表，遵守外键顺序（messages → conversations → members）
  await env.DB.exec(
    "DELETE FROM messages;\nDELETE FROM conversations;\nDELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;"
  );
});

async function seedUserAndMember(): Promise<{ userId: string; memberId: string }> {
  const userId = "u-1";
  const memberId = "m-1";
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)"
  )
    .bind(userId, "seed@example.com", "x", now)
    .run();
  await env.DB.prepare(
    "INSERT INTO members (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(memberId, userId, "妈妈-李楠", now, now)
    .run();
  return { userId, memberId };
}

async function insertDoc(
  id: string,
  memberId: string,
  userId: string,
  sha256: string
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO documents
       (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256,
        parse_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
  )
    .bind(
      id,
      memberId,
      userId,
      `users/${userId}/members/${memberId}/${id}.jpg`,
      "化验单.jpg",
      "image/jpeg",
      1024,
      sha256,
      Date.now()
    )
    .run();
}

describe("迁移 0003", () => {
  it("documents 默认 parse_attempts 为 0", async () => {
    const { userId, memberId } = await seedUserAndMember();
    await insertDoc("d-1", memberId, userId, "a".repeat(64));
    const row = await env.DB.prepare(
      "SELECT parse_attempts, parse_status FROM documents WHERE id = ?"
    )
      .bind("d-1")
      .first<{ parse_attempts: number; parse_status: string }>();
    expect(row?.parse_attempts).toBe(0);
    expect(row?.parse_status).toBe("pending");
  });

  it("同成员内 sha256 重复被唯一索引拒绝", async () => {
    const { userId, memberId } = await seedUserAndMember();
    const sha = "b".repeat(64);
    await insertDoc("d-1", memberId, userId, sha);
    await expect(insertDoc("d-2", memberId, userId, sha)).rejects.toThrow();
  });

  it("不同成员可以有相同 sha256（去重只在成员内）", async () => {
    const { userId, memberId } = await seedUserAndMember();
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO members (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("m-2", userId, "爸爸", now, now)
      .run();
    const sha = "c".repeat(64);
    await insertDoc("d-1", memberId, userId, sha);
    await insertDoc("d-2", "m-2", userId, sha);
    const { results } = await env.DB.prepare("SELECT id FROM documents ORDER BY id").all();
    expect(results).toHaveLength(2);
  });

  it("删除成员级联清除 documents / chunks / document_facts（规格 9.5 红线 5 的 D1 部分）", async () => {
    const { userId, memberId } = await seedUserAndMember();
    await insertDoc("d-1", memberId, userId, "d".repeat(64));
    await env.DB.prepare(
      `INSERT INTO chunks (id, document_id, member_id, seq, text, char_start, char_end)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind("c-1", "d-1", memberId, 0, "空腹血糖 8.9", 0, 12)
      .run();
    await env.DB.prepare(
      `INSERT INTO document_facts
         (id, document_id, member_id, category, name, fact_date, source_quote)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind("f-1", "d-1", memberId, "lab", "空腹血糖", "2026-03-14", "空腹血糖 8.9 mmol/L")
      .run();

    await env.DB.prepare("DELETE FROM members WHERE id = ?").bind(memberId).run();

    for (const table of ["documents", "chunks", "document_facts"]) {
      const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
      expect(row?.n, `${table} 应被级联清空`).toBe(0);
    }
  });

  it("趋势索引存在（document_facts 按 member_id + name_norm + fact_date）", async () => {
    const row = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_facts_trend'"
    ).first<{ name: string }>();
    expect(row?.name).toBe("idx_facts_trend");
  });
});

describe("迁移 0005", () => {
  it("新增可空解析开始时间，不用文档创建时间伪造旧任务认领时间", async () => {
    const { results } = await env.DB.prepare("PRAGMA table_info(documents)").all<{ name: string; type: string; notnull: number }>();
    expect(results.find((column) => column.name === "parse_started_at")).toMatchObject({ type: "INTEGER", notnull: 0 });
    const { userId, memberId } = await seedUserAndMember();
    await insertDoc("legacy", memberId, userId, "e".repeat(64));
    await env.DB.prepare("UPDATE documents SET parse_status='processing',parse_claimed=1 WHERE id='legacy'").run();
    const row = await env.DB.prepare("SELECT parse_started_at FROM documents WHERE id='legacy'").first<{ parse_started_at: number | null }>();
    expect(row).toEqual({ parse_started_at: null });
  });
});

async function insertConversation(
  id: string,
  memberId: string,
  userId: string,
  title = "血糖趋势"
): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(id, memberId, userId, title, now, now)
    .run();
}

async function insertMessage(
  id: string,
  conversationId: string,
  memberId: string,
  role: string,
  content = "最近血糖怎么样？"
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO messages (id, conversation_id, member_id, role, content, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(id, conversationId, memberId, role, content, Date.now())
    .run();
}

describe("迁移 0004", () => {
  it("删除成员级联清除 conversations / messages（隔离红线的 D1 部分）", async () => {
    const { userId, memberId } = await seedUserAndMember();
    await insertConversation("cv-1", memberId, userId);
    await insertMessage("msg-1", "cv-1", memberId, "user");
    await insertMessage("msg-2", "cv-1", memberId, "assistant", "空腹血糖 8.9 mmol/L，偏高。");

    await env.DB.prepare("DELETE FROM members WHERE id = ?").bind(memberId).run();

    for (const table of ["conversations", "messages"]) {
      const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
      expect(row?.n, `${table} 应被级联清空`).toBe(0);
    }
  });

  it("删除会话级联清除其 messages", async () => {
    const { userId, memberId } = await seedUserAndMember();
    await insertConversation("cv-1", memberId, userId);
    await insertConversation("cv-2", memberId, userId, "用药提醒");
    await insertMessage("msg-1", "cv-1", memberId, "user");
    await insertMessage("msg-2", "cv-2", memberId, "user");

    await env.DB.prepare("DELETE FROM conversations WHERE id = ?").bind("cv-1").run();

    const { results } = await env.DB.prepare("SELECT id FROM messages ORDER BY id").all<{ id: string }>();
    expect(results.map((r) => r.id)).toEqual(["msg-2"]);
  });

  it("messages.citations 默认 '[]'，role 只接受 user/assistant", async () => {
    const { userId, memberId } = await seedUserAndMember();
    await insertConversation("cv-1", memberId, userId);
    await insertMessage("msg-1", "cv-1", memberId, "user");
    const row = await env.DB.prepare(
      "SELECT citations, model, token_usage FROM messages WHERE id = ?"
    )
      .bind("msg-1")
      .first<{ citations: string; model: string | null; token_usage: string | null }>();
    expect(row?.citations).toBe("[]");
    expect(row?.model).toBeNull();
    expect(row?.token_usage).toBeNull();

    await expect(insertMessage("msg-bad", "cv-1", memberId, "system")).rejects.toThrow();
  });

  it("会话与消息索引存在", async () => {
    const expected = [
      "idx_conversations_member",
      "idx_conversations_user",
      "idx_messages_conversation",
      "idx_messages_member_created",
    ];
    const { results } = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name IN
         ('idx_conversations_member', 'idx_conversations_user',
          'idx_messages_conversation', 'idx_messages_member_created')
       ORDER BY name`
    ).all<{ name: string }>();
    expect(results.map((r) => r.name)).toEqual([...expected].sort());
  });
});
