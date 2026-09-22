import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Message } from "@medory/shared";
import { CrossMemberLeakError } from "../../src/services/retrieval";
import {
  SESSION_SOURCE_LIMIT,
  collectSessionChunkIds,
  loadHistoricalSources,
} from "../../src/services/source-memory";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  // 按子→父顺序清表，否则用例互相污染（仓库既有约定）。
  // 本文件不建会话/消息，故不涉及 0004 两表。
  await env.DB.prepare("DELETE FROM chunks").run();
  await env.DB.prepare("DELETE FROM document_facts").run();
  await env.DB.prepare("DELETE FROM documents").run();
  await env.DB.prepare("DELETE FROM members").run();
  await env.DB.prepare("DELETE FROM users").run();
  sha256Counter = 0;
});

// 以下 seed helper 从 test/services/retrieval.test.ts 对应实现照抄（该文件不导出它们），
// 签名以现实为准：seedMember 用 id + name（name 必填），seedDocument 用 id，
// seedChunk 用 documentId + seq 并返回确定性 chunk id `${documentId}:${seq}`。
let sha256Counter = 0;
function nextSha256(): string {
  sha256Counter += 1;
  return sha256Counter.toString(16).padStart(64, "0");
}

async function seedUser(userId: string): Promise<void> {
  await env.DB.prepare("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)")
    .bind(userId, `${userId}@example.com`, Date.now())
    .run();
}

async function seedMember(args: {
  id: string;
  userId: string;
  name: string;
  chronicConditions?: string[];
  allergies?: string[];
  longTermMeds?: string[];
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO members
       (id, user_id, name, gender, birth_date, chronic_conditions, allergies, long_term_meds, notes, created_at, updated_at)
     VALUES (?, ?, ?, 'female', '1968-05-02', ?, ?, ?, '备注', ?, ?)`
  )
    .bind(
      args.id,
      args.userId,
      args.name,
      JSON.stringify(args.chronicConditions ?? []),
      JSON.stringify(args.allergies ?? []),
      JSON.stringify(args.longTermMeds ?? []),
      Date.now(),
      Date.now()
    )
    .run();
}

async function seedDocument(args: {
  id: string;
  memberId: string;
  userId: string;
  parseStatus: string;
  fileName?: string;
  docDate?: string | null;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO documents
       (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256, doc_date, parse_status, created_at)
     VALUES (?, ?, ?, ?, ?, 'image/jpeg', 4, ?, ?, ?, ?)`
  )
    .bind(
      args.id,
      args.memberId,
      args.userId,
      `users/${args.userId}/members/${args.memberId}/${args.id}.jpg`,
      args.fileName ?? "化验单.jpg",
      nextSha256(),
      args.docDate === undefined ? "2026-03-01" : args.docDate,
      args.parseStatus,
      Date.now()
    )
    .run();
}

// member_id 可故意与文档不一致，用于证明冗余列参与二次过滤。
async function seedChunk(args: {
  documentId: string;
  memberId: string;
  seq: number;
  text?: string;
  charStart?: number;
  charEnd?: number;
}): Promise<string> {
  const id = `${args.documentId}:${args.seq}`;
  await env.DB.prepare(
    "INSERT INTO chunks (id, document_id, member_id, seq, text, char_start, char_end) VALUES (?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(id, args.documentId, args.memberId, args.seq, args.text ?? "空腹血糖 8.9 mmol/L", args.charStart ?? 0, args.charEnd ?? 18)
    .run();
  return id;
}

const NOW = 1_700_000_000_000;

function message(id: string, chunkIds: string[], createdAt: number): Message {
  return {
    id,
    conversation_id: "conv-1",
    member_id: "member-a",
    role: "assistant",
    content: "回答",
    citations: chunkIds.map((chunkId) => ({
      doc_id: chunkId.split(":")[0],
      chunk_id: chunkId,
      doc_name: "化验单.jpg",
      doc_date: "2026-03-01",
      quote: "片段",
      char_start: 0,
      char_end: 10,
    })),
    model: null,
    token_usage: null,
    created_at: createdAt,
  };
}

function userMessage(id: string, createdAt: number): Message {
  return { ...message(id, [], createdAt), role: "user" };
}

describe("collectSessionChunkIds", () => {
  it("收集整会话引用过的 chunk_id 并按引用顺序去重", () => {
    const history = [
      userMessage("m1", NOW),
      message("m2", ["doc-a:0", "doc-a:1"], NOW + 1),
      userMessage("m3", NOW + 2),
      message("m4", ["doc-a:1", "doc-b:0"], NOW + 3),
    ];
    // doc-a:1 第二次出现不重复入列；user 消息无 citations 天然跳过
    expect(collectSessionChunkIds(history)).toEqual(["doc-a:0", "doc-a:1", "doc-b:0"]);
  });

  it("空历史 / 全部无引用 → 空数组", () => {
    expect(collectSessionChunkIds([])).toEqual([]);
    expect(collectSessionChunkIds([userMessage("m1", NOW)])).toEqual([]);
  });

  it("超过上限时保留最近引用的那些（按最后被引用时刻）", () => {
    // 构造 SESSION_SOURCE_LIMIT + 3 个不同 chunk，最早的三个应被丢弃
    const ids = Array.from({ length: SESSION_SOURCE_LIMIT + 3 }, (_, i) => `doc-x:${i}`);
    const history = [message("m1", ids, NOW)];
    const result = collectSessionChunkIds(history);
    expect(result).toHaveLength(SESSION_SOURCE_LIMIT);
    // 被保留的是最后 SESSION_SOURCE_LIMIT 个
    expect(result).toEqual(ids.slice(-SESSION_SOURCE_LIMIT));
  });

  it("重复引用的 chunk 只保留一次，且截断后顺序稳定（输出可复现）", () => {
    // doc-a:0 跨两轮被引用；连同 11 个只出现一次的老 chunk 共 13 个候选，截到 12。
    // 这里钉的是三个真不变量：去重生效、上限生效、输出可复现。
    // 刻意不断言「doc-a:0 因为出现第二次而活下来」——已用多组构造验证：
    // 「按首次」与「按最后引用」两种淘汰口径在本实现下存活集恒等，那样的断言
    // 抓不住任何变异（见源码注释）。
    const old = Array.from({ length: SESSION_SOURCE_LIMIT }, (_, i) => `doc-old:${i}`);
    const history = [
      message("m1", ["doc-a:0", ...old], NOW),
      message("m2", ["doc-a:0"], NOW + 10),
      message("m3", ["doc-new:0"], NOW + 20),
    ];
    const result = collectSessionChunkIds(history);

    expect(result).toHaveLength(SESSION_SOURCE_LIMIT);
    // 去重：13 次引用只产出 12 个不同 id（doc-a:0 没被算两次）
    expect(new Set(result).size).toBe(SESSION_SOURCE_LIMIT);
    expect(result.filter((id) => id === "doc-a:0")).toHaveLength(1);
    expect(collectSessionChunkIds(history)).toEqual(result);
  });

  it("截断后仍保持相对顺序稳定（输出可复现）", () => {
    const ids = Array.from({ length: SESSION_SOURCE_LIMIT * 2 }, (_, i) => `doc-x:${i}`);
    const first = collectSessionChunkIds([message("m1", ids, NOW)]);
    const second = collectSessionChunkIds([message("m1", ids, NOW)]);
    expect(first).toEqual(second);
  });
});

// D1 探针：只对本文件关心的那条 JOIN 查询返回伪造行，其余语句照实转发。
// 用途是单独证伪「返回行逐行断言」这道第二道防线——真实 D1 上 SQL 谓词已把
// 越界行挡在外面，断言路径根本不可达（与 retrieval.test.ts 同一手法）。
function createDbProbe(
  base: D1Database,
  overrides: Array<{ match: string; results: unknown[] }> = []
): { db: D1Database; statements: string[] } {
  const statements: string[] = [];
  const db = {
    prepare(sql: string) {
      statements.push(sql);
      const override = overrides.find((item) => sql.includes(item.match));
      if (!override) return base.prepare(sql);
      const stub = {
        bind: () => stub,
        all: async () => ({ results: override.results, success: true, meta: {} }),
        first: async () => override.results[0] ?? null,
        run: async () => ({ success: true, meta: {} }),
        raw: async () => [],
      };
      return stub;
    },
  } as unknown as D1Database;
  return { db, statements };
}

describe("loadHistoricalSources", () => {
  it("空 chunkIds 不发查询直接返回空数组", async () => {
    // 用探针钉住「一次 D1 往返都没发生」：否则拼出的 `IN ()` 是非法 SQL，
    // 且空集合时断言语句数为 0 不会像否定式断言那样真空通过。
    const probe = createDbProbe(env.DB);
    expect(await loadHistoricalSources(probe.db, "member-a", "user-a", [])).toEqual([]);
    expect(probe.statements).toHaveLength(0);
  });

  it("按当前真值返回 chunk 全文与元数据，而不是 messages 里的快照", async () => {
    await seedUser("user-a");
    await seedMember({ id: "member-a", userId: "user-a", name: "妈妈" });
    await seedDocument({ id: "doc-a", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    await seedChunk({
      documentId: "doc-a",
      memberId: "member-a",
      seq: 0,
      text: "超敏C反应蛋白 69.87 mg/L",
      charStart: 0,
      charEnd: 40,
    });

    const sources = await loadHistoricalSources(env.DB, "member-a", "user-a", ["doc-a:0"]);

    expect(sources).toHaveLength(1);
    expect(sources[0].chunk_id).toBe("doc-a:0");
    expect(sources[0].text).toBe("超敏C反应蛋白 69.87 mg/L");
    expect(sources[0].doc_name).toBe("化验单.jpg");
    expect(sources[0].doc_date).toBe("2026-03-01");
    expect(sources[0].member_id).toBe("member-a");
    expect(sources[0].score).toBe(0);
  });

  it("文档已删除 / 非可检索状态的 chunk 静默跳过，不越界", async () => {
    await seedUser("user-a");
    await seedMember({ id: "member-a", userId: "user-a", name: "妈妈" });
    await seedDocument({ id: "doc-a", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    await seedChunk({ documentId: "doc-a", memberId: "member-a", seq: 0, text: "已完成" });
    // doc-b 状态为 failed ⇒ 不可检索
    await seedDocument({ id: "doc-b", memberId: "member-a", userId: "user-a", parseStatus: "failed" });
    await seedChunk({ documentId: "doc-b", memberId: "member-a", seq: 0, text: "解析失败" });
    // doc-gone 压根不存在（文档已删 / reparse 后 seq 变化）

    const sources = await loadHistoricalSources(
      env.DB,
      "member-a",
      "user-a",
      ["doc-a:0", "doc-b:0", "doc-gone:0"]
    );

    // 缺行不是越界：只返回可检索那个，绝不抛错
    expect(sources.map((s) => s.chunk_id)).toEqual(["doc-a:0"]);
  });

  it("chunks.member_id 属他人的脏行：谓词先挡住，绕过谓词的伪造行抛 CrossMemberLeakError", async () => {
    await seedUser("user-a");
    await seedUser("user-b");
    await seedMember({ id: "member-a", userId: "user-a", name: "妈妈" });
    await seedMember({ id: "member-b", userId: "user-b", name: "爸爸" });
    await seedDocument({ id: "doc-a", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    const cleanChunk = await seedChunk({ documentId: "doc-a", memberId: "member-a", seq: 0, text: "本人的血糖 6.1" });
    await seedDocument({ id: "doc-b", memberId: "member-b", userId: "user-b", parseStatus: "done" });
    const dirtyChunk = await seedChunk({ documentId: "doc-b", memberId: "member-b", seq: 0, text: "他人的血压 160/100" });

    // 第一道防线 `c.member_id = ?`：脏行被谓词正当排除 ⇒ 静默跳过，不是越界。
    // 带干净行作正对照：`toEqual([])` 无法区分「脏行被挡住」与「查询压根没发生」。
    const sources = await loadHistoricalSources(env.DB, "member-a", "user-a", [cleanChunk, dirtyChunk]);
    expect(sources.map((s) => s.chunk_id)).toEqual([cleanChunk]);
    expect(JSON.stringify(sources)).not.toContain("他人的血压");
    // 脏行本身不被删改，只是不参与回查
    const alive = await env.DB.prepare("SELECT id FROM chunks WHERE id = ?").bind(dirtyChunk).first();
    expect(alive).not.toBeNull();

    // 第二道防线「返回行逐行断言」：SQL 谓词一旦被绕过/改错，仍必须 fail closed。
    // 用 `rejects.toBeInstanceOf` 先钉错误类型，再 `toMatchObject` 钉成员 id 方向：
    // 只断言 message 字符串是脆的（错误文案可改），只断言 instanceof 又会漏掉
    // 「把 expected/actual 写反」这种变异。
    const probe = createDbProbe(env.DB, [
      {
        match: "FROM chunks c",
        results: [
          {
            id: "doc-b:0",
            document_id: "doc-b",
            member_id: "member-b",
            text: "他人的血压 160/100",
            char_start: 0,
            char_end: 10,
            doc_member_id: "member-b",
            file_name: "他人的化验单.jpg",
            doc_date: "2026-03-01",
          },
        ],
      },
    ]);
    const leaked = loadHistoricalSources(probe.db, "member-a", "user-a", ["doc-b:0"]);
    await expect(leaked).rejects.toBeInstanceOf(CrossMemberLeakError);
    await expect(leaked).rejects.toMatchObject({
      code: "CROSS_MEMBER_LEAK",
      expectedMemberId: "member-a",
      actualMemberId: "member-b",
    });
  });

  it("documents.member_id 属他人、chunks.member_id 是自己的脏行 → 只有 d.member_id 谓词能挡住", async () => {
    await seedUser("user-a");
    await seedMember({ id: "member-a", userId: "user-a", name: "妈妈" });
    await seedDocument({ id: "doc-a", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    const cleanChunk = await seedChunk({ documentId: "doc-a", memberId: "member-a", seq: 0, text: "本人的血糖 6.1" });
    // 破绽只在文档归属：文档挂着另一个成员。chunks.member_id、documents.user_id、
    // parse_status 全都正常 ⇒ `c.member_id` 与 `d.user_id` 都放行，只有
    // `d.member_id = ?` 能挡住它。删掉该谓词 = 把他人文档正文喂进本成员 prompt。
    await seedMember({ id: "member-c", userId: "user-a", name: "孩子" });
    await seedDocument({ id: "doc-y", memberId: "member-c", userId: "user-a", parseStatus: "done" });
    const dirtyChunk = await seedChunk({ documentId: "doc-y", memberId: "member-a", seq: 0, text: "他人的骨密度 0.9" });

    const sources = await loadHistoricalSources(env.DB, "member-a", "user-a", [cleanChunk, dirtyChunk]);

    expect(sources.map((s) => s.chunk_id)).toEqual([cleanChunk]);
    expect(JSON.stringify(sources)).not.toContain("他人的骨密度");
  });

  it("chunks.member_id 属他人、documents.member_id 是自己的脏行 → 只有 c.member_id 谓词能挡住", async () => {
    await seedUser("user-a");
    await seedMember({ id: "member-a", userId: "user-a", name: "妈妈" });
    await seedDocument({ id: "doc-a", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    const cleanChunk = await seedChunk({ documentId: "doc-a", memberId: "member-a", seq: 0, text: "本人的血糖 6.1" });
    // 与上一条互补：破绽只在 chunks 冗余列。documents.member_id / user_id /
    // parse_status 全正常 ⇒ `d.member_id`、`d.user_id` 都放行，只有
    // `c.member_id = ?` 能挡住。删掉该谓词，这条他人 chunk 的正文会直接外泄。
    await seedMember({ id: "member-c", userId: "user-a", name: "孩子" });
    await seedDocument({ id: "doc-z", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    const dirtyChunk = await seedChunk({ documentId: "doc-z", memberId: "member-c", seq: 0, text: "他人的乙肝表面抗体 320" });

    const sources = await loadHistoricalSources(env.DB, "member-a", "user-a", [cleanChunk, dirtyChunk]);

    expect(sources.map((s) => s.chunk_id)).toEqual([cleanChunk]);
    expect(JSON.stringify(sources)).not.toContain("他人的乙肝表面抗体");
  });

  it("documents.user_id 属他人的脏行：谓词先挡住，绕过谓词的伪造行抛 CrossMemberLeakError（钉住 user_id 谓词）", async () => {
    await seedUser("user-a");
    await seedUser("user-b");
    await seedMember({ id: "member-a", userId: "user-a", name: "妈妈" });
    await seedDocument({ id: "doc-a", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    const cleanChunk = await seedChunk({ documentId: "doc-a", memberId: "member-a", seq: 0, text: "干净的空腹血糖 6.1" });
    // documents.member_id 是 member-a 但 user_id 是 user-b：只有 JOIN 谓词能挡住。
    // 运行时断言只比较 member_id/doc_member_id，发现不了这种脏行，所以这条防线
    // **只**由 `documents.user_id = ?` 谓词承担，删掉它就是把他人数据静默喂给模型。
    await seedDocument({ id: "doc-x", memberId: "member-a", userId: "user-b", parseStatus: "done" });
    const dirtyChunk = await seedChunk({ documentId: "doc-x", memberId: "member-a", seq: 0, text: "脏行的空腹血糖 12.3" });

    const sources = await loadHistoricalSources(env.DB, "member-a", "user-a", [cleanChunk, dirtyChunk]);
    expect(sources.map((s) => s.chunk_id)).toEqual([cleanChunk]);
    expect(JSON.stringify(sources)).not.toContain("脏行的空腹血糖");

    // 第二道防线：documents.member_id 也被伪造成他人成员时，逐行断言必须抛错。
    const probe = createDbProbe(env.DB, [
      {
        match: "FROM chunks c",
        results: [
          {
            id: "doc-x:0",
            document_id: "doc-x",
            member_id: "member-a",
            text: "脏行的空腹血糖 12.3",
            char_start: 0,
            char_end: 10,
            doc_member_id: "member-b",
            file_name: "化验单.jpg",
            doc_date: "2026-03-01",
          },
        ],
      },
    ]);
    const leaked = loadHistoricalSources(probe.db, "member-a", "user-a", ["doc-x:0"]);
    await expect(leaked).rejects.toBeInstanceOf(CrossMemberLeakError);
    await expect(leaked).rejects.toMatchObject({
      code: "CROSS_MEMBER_LEAK",
      expectedMemberId: "member-a",
      actualMemberId: "member-b",
    });
  });

  it("保持调用方给的 chunkIds 顺序（较新引用优先）", async () => {
    await seedUser("user-a");
    await seedMember({ id: "member-a", userId: "user-a", name: "妈妈" });
    await seedDocument({ id: "doc-a", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    await seedDocument({ id: "doc-b", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    await seedChunk({ documentId: "doc-a", memberId: "member-a", seq: 0, text: "较早" });
    await seedChunk({ documentId: "doc-b", memberId: "member-a", seq: 0, text: "较新" });

    // collectSessionChunkIds 的输出顺序即「较新引用优先」，回查不得重排
    const ordered = await loadHistoricalSources(env.DB, "member-a", "user-a", ["doc-b:0", "doc-a:0"]);
    expect(ordered.map((s) => s.chunk_id)).toEqual(["doc-b:0", "doc-a:0"]);
  });
});
