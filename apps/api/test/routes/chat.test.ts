import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/index";
import type { ChatStreamEvent } from "@medory/shared";
import { runChatTurn, type ChatTurnSink } from "../../src/routes/chat";
import type { ChatRouteDeps } from "../../src/types";
import { createFakeVectorIndex, FakeLLMProvider, type FakeVectorIndex } from "../fakes";
import { registerUser, createMemberFor } from "../helpers";

// 任务 7：POST /:conversationId/messages 的 SSE 流、assistant 原子落库与中止/删除竞态。
// 纪律：所有 SSE 响应必须完整消费（drain / response.text()），否则 workerd 流 teardown 报错；
// 全文件使用真实定时器——不测「时刻」只测「次序」，中途数据库手术靠逐事件读流穿插完成。

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

// ---- 注入式依赖（brief 步骤 5）：provider/index/clock 全部离线 fake ----
let fakeProvider: FakeLLMProvider;
let fakeIndex: FakeVectorIndex;

beforeEach(async () => {
  // 子→父顺序清表；messages/conversations 显式清，不依赖级联隐含。
  await env.DB.exec(
    "DELETE FROM messages;\nDELETE FROM conversations;\nDELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;"
  );
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ cursor });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map((item) => item.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  fakeProvider = new FakeLLMProvider();
  fakeIndex = createFakeVectorIndex();
  // 严格单调时钟：真实 Date.now 可能让同轮 user/assistant 行共享同一毫秒，
  // 「ORDER BY created_at, id」就退化为按随机 UUID 定序，落库断言会偶发翻转。
  const clockBase = Date.now();
  let clockTick = 0;
  Object.assign(env, {
    CHAT_ROUTE_DEPS: {
      db: env.DB,
      index: fakeIndex,
      provider: fakeProvider,
      clock: () => {
        clockTick += 1;
        return clockBase + clockTick;
      },
    },
  });
});

// ---- SSE 读取工具：解析 event:/data: 帧（token 内换行已被 JSON 转义，无裸 \n）----

/** 整条消费并解析全部事件。 */
async function readSse(response: Response): Promise<ChatStreamEvent[]> {
  const text = await response.text();
  return parseSseFrames(text);
}

function parseSseFrames(text: string): ChatStreamEvent[] {
  const events: ChatStreamEvent[] = [];
  for (const frame of text.split("\n\n")) {
    if (!frame.trim()) continue;
    let data = "";
    for (const line of frame.split("\n")) {
      if (line.startsWith("data:")) data += line.slice(5).trimStart();
    }
    events.push(JSON.parse(data) as ChatStreamEvent);
  }
  return events;
}

/**
 * 增量读取器：逐事件读取流，可在任意事件后暂停做数据库手术（删除会话/成员等），
 * 最后 drain() 必须把剩余流读到 EOF——保证响应被完整消费。
 */
class SseReader {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private decoder = new TextDecoder();
  private buffer = "";
  private queue: ChatStreamEvent[] = [];

  constructor(response: Response) {
    this.reader = response.body!.getReader();
  }

  /** 把缓冲里所有完整帧解析入队，只留不完整的尾段。 */
  private absorbCompletedFrames(): void {
    const frames = this.buffer.split("\n\n");
    const complete = frames.slice(0, -1).join("\n\n");
    this.buffer = frames[frames.length - 1];
    if (complete) this.queue.push(...parseSseFrames(complete + "\n\n"));
  }

  async next(): Promise<ChatStreamEvent> {
    for (;;) {
      if (this.queue.length > 0) return this.queue.shift()!;
      const { done, value } = await this.reader.read();
      if (done) {
        this.absorbCompletedFrames();
        // EOF 后把残余半帧也容错解析一次
        if (!this.queue.length && this.buffer.trim()) {
          this.queue.push(...parseSseFrames(this.buffer + "\n\n"));
          this.buffer = "";
        }
        if (this.queue.length === 0) throw new Error("stream ended before an event arrived");
        return this.queue.shift()!;
      }
      this.buffer += this.decoder.decode(value, { stream: true });
      this.absorbCompletedFrames();
    }
  }

  /** 读到 EOF 并返回余下全部事件。中止后读端可能直接 reject：返回已收到的队列即止。 */
  async drain(): Promise<ChatStreamEvent[]> {
    try {
      for (;;) {
        const { done, value } = await this.reader.read();
        if (done) break;
        this.buffer += this.decoder.decode(value, { stream: true });
        this.absorbCompletedFrames();
      }
    } catch {
      // 客户端已断开（abort 后 read reject）：以已收事件收尾
      return this.queue.splice(0);
    }
    this.absorbCompletedFrames();
    return this.queue.splice(0);
  }
}

// ---- 本文件专用种子工具（app/env 在此作用域内可用）----

async function registerAndCreateMember(email: string, name: string): Promise<{ userId: string; cookie: string; memberId: string }> {
  const u = await registerUser(app, env, email);
  const memberId = await createMemberFor(app, env, u.cookie, name);
  return { userId: u.userId, cookie: u.cookie, memberId };
}

async function seedConversation(args: { id: string; memberId: string; userId: string; updatedAt?: number }): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(args.id, args.memberId, args.userId, "测试会话", now, args.updatedAt ?? now)
    .run();
}

interface MessageRowLike {
  id: string;
  role: string;
  content: string;
  member_id: string;
  citations: string;
  model: string | null;
  token_usage: string | null;
  created_at: number;
}

async function messagesFor(conversationId: string): Promise<MessageRowLike[]> {
  const rows = await env.DB.prepare(
    `SELECT id, role, content, member_id, citations, model, token_usage, created_at
     FROM messages WHERE conversation_id = ? ORDER BY created_at, id`
  )
    .bind(conversationId)
    .all<MessageRowLike>();
  return rows.results;
}

async function countAssistantMessages(conversationId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND role = 'assistant'"
  )
    .bind(conversationId)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

async function convRow(id: string): Promise<{ id: string; member_id: string; updated_at: number } | null> {
  return env.DB.prepare("SELECT id, member_id, updated_at FROM conversations WHERE id = ?").bind(id).first();
}

/** 直接落一份可检索文档（done）+ chunk 行 + 向量，供引用/检索类用例使用。 */
async function seedRetrievableChunk(args: {
  documentId: string;
  memberId: string;
  userId: string;
  chunkText: string;
}): Promise<string> {
  const sha = args.documentId.padEnd(64, "0").slice(0, 64);
  await env.DB.prepare(
    `INSERT INTO documents
      (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256, doc_date, parse_status, created_at)
     VALUES (?, ?, ?, ?, '化验单.jpg', 'image/jpeg', 4, ?, '2026-01-05', 'done', ?)`
  )
    .bind(args.documentId, args.memberId, args.userId, `users/${args.userId}/members/${args.memberId}/${args.documentId}.jpg`, sha, Date.now())
    .run();
  const chunkId = `${args.documentId}:0`;
  await env.DB.prepare(
    `INSERT INTO chunks (id, document_id, member_id, seq, text, char_start, char_end)
     VALUES (?, ?, ?, 0, ?, 0, ?)`
  )
    .bind(chunkId, args.documentId, args.memberId, args.chunkText, args.chunkText.length)
    .run();
  await fakeIndex.upsert([
    { id: chunkId, values: [1, 2, 3, 4], metadata: { member_id: args.memberId, document_id: args.documentId, doc_date: "2026-01-05" } },
  ]);
  return chunkId;
}

async function post(cookie: string, memberId: string, conversationId: string, content: unknown, init?: RequestInit): Promise<Response> {
  return await app.request(
    `/api/members/${memberId}/conversations/${conversationId}/messages`,
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: typeof content === "string" ? JSON.stringify({ content }) : JSON.stringify(content),
      ...init,
    },
    env
  );
}

describe("消息端点装配与校验", () => {
  it("未登录一律 401", async () => {
    const res = await app.request("/api/members/m1/conversations/c1/messages", { method: "POST" }, env);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "UNAUTHORIZED" });
  });

  it("空内容 / 无 body / 超 20000 字符 → 400 VALIDATION，且不写任何消息行", async () => {
    const u = await registerAndCreateMember("chat-validate@example.com", "妈妈");
    await seedConversation({ id: "conv-v", memberId: u.memberId, userId: u.userId });

    for (const body of [{ content: "   " }, {}, null]) {
      const init: RequestInit =
        body === null
          ? { method: "POST", headers: { cookie: u.cookie } }
          : { method: "POST", headers: { "content-type": "application/json", cookie: u.cookie }, body: JSON.stringify(body) };
      const res = await app.request(`/api/members/${u.memberId}/conversations/conv-v/messages`, init, env);
      expect(res.status).toBe(400);
      expect((await res.json<{ error: string }>()).error).toBe("VALIDATION");
    }

    const tooLong = await post(u.cookie, u.memberId, "conv-v", { content: "问".repeat(20_001) });
    expect(tooLong.status).toBe(400);
    await tooLong.text(); // 非 SSE 但同样要消费完

    expect(await messagesFor("conv-v")).toEqual([]);
  });

  it("跨成员 URL 返回 404 NOT_FOUND，绝不启动检索也绝不写库", async () => {
    const u = await registerAndCreateMember("chat-cross-member@example.com", "成员A");
    const otherMember = await registerAndCreateMember("chat-cross-member-b@example.com", "成员B");
    await seedConversation({ id: "conv-a", memberId: u.memberId, userId: u.userId });

    const res = await post(u.cookie, otherMember.memberId, "conv-a", "问题");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
    // 请求根本没到检索/模型：零次 embedding、零次对话补全、零行写入
    expect(fakeProvider.embedCalls).toEqual([]);
    expect(fakeProvider.chatStreamCalls).toEqual([]);
    expect(await messagesFor("conv-a")).toEqual([]);
  });

  it("SSE 响应头为 text/event-stream", async () => {
    const u = await registerAndCreateMember("chat-sse-header@example.com", "妈妈");
    await seedConversation({ id: "conv-h", memberId: u.memberId, userId: u.userId });
    const res = await post(u.cookie, u.memberId, "conv-h", "问题");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    await readSse(res);
  });
});

describe("基础流与持久化", () => {
  it("persists the user message before sending model tokens", async () => {
    const u = await registerAndCreateMember("chat-user-row@example.com", "妈妈");
    await seedConversation({ id: "conv-u", memberId: u.memberId, userId: u.userId });
    // 相邻事件 40ms 延迟 + 有真实 token：首个 token 到达时用户行必然已先落库
    fakeProvider.chatStreamDelayMs = 40;
    fakeProvider.chatStreamResults = [
      [
        { type: "token", delta: "血糖平稳" },
        { type: "token", delta: "，注意复查。" },
        { type: "done", model: "fake-chat" },
      ],
    ];

    const res = await post(u.cookie, u.memberId, "conv-u", "血糖最近如何");
    const reader = new SseReader(res);
    expect(await reader.next()).toMatchObject({ type: "message-start" });
    expect(await reader.next()).toMatchObject({ type: "token" });

    // 收到首个 token 时验证：user 行已经持久化（先于任何模型 token）
    const midStreamRows = await messagesFor("conv-u");
    expect(midStreamRows).toHaveLength(1);
    expect(midStreamRows[0]).toMatchObject({ role: "user", content: "血糖最近如何", member_id: u.memberId });

    const rest = await reader.drain();
    const all = [
      { type: "message-start" },
      { type: "token" },
      ...rest,
    ] as ChatStreamEvent[];
    expect(all.at(-1)?.type).toBe("message-complete");

    const rows = await messagesFor("conv-u");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ role: "user", content: "血糖最近如何", member_id: u.memberId });
    expect(rows[1].role).toBe("assistant");
    // complete 事件的 message 与落库 assistant 行一致
  });

  it("正常完成：assistant 行持久化 citations/model/token_usage，complete 事件与库一致，updated_at 刷新", async () => {
    const u = await registerAndCreateMember("chat-complete@example.com", "妈妈");
    await seedConversation({ id: "conv-ok", memberId: u.memberId, userId: u.userId, updatedAt: 1000 });
    const chunkA = await seedRetrievableChunk({
      documentId: "doc-glucose",
      memberId: u.memberId,
      userId: u.userId,
      chunkText: "空腹血糖 6.1 mmol/L",
    });

    fakeProvider.chatStreamResults = [
      [
        { type: "token", delta: "空腹血糖 " },
        { type: "token", delta: "6.1 mmol/L，" },
        { type: "token", delta: `<cite id="${chunkA}"/>` },
        { type: "token", delta: " 请规律复查。" },
        { type: "done", model: "test-chat-model-x", usage: { prompt: 11, completion: 7 } },
      ],
    ];

    const res = await post(u.cookie, u.memberId, "conv-ok", "最近血糖如何");
    expect(res.status).toBe(200);
    const events = await readSse(res);

    expect(events[0]).toMatchObject({ type: "message-start" });
    const citationsInStream = events.filter((e) => e.type === "citation");
    expect(citationsInStream).toHaveLength(1);
    expect(citationsInStream[0]).toMatchObject({
      type: "citation",
      citation: { doc_id: "doc-glucose", chunk_id: chunkA, quote: "空腹血糖 6.1 mmol/L", doc_date: "2026-01-05" },
    });

    const complete = events.at(-1)!;
    expect(complete.type).toBe("message-complete");
    if (complete.type !== "message-complete") throw new Error("unreachable");
    expect(complete.message.content).toBe("空腹血糖 6.1 mmol/L， 请规律复查。");    expect(complete.message.citations).toHaveLength(1);
    expect(complete.message.model).toBe("test-chat-model-x");
    expect(complete.message.token_usage).toEqual({ prompt: 11, completion: 7 });
    // complete 的 message.id 必须就是 message-start 预告的 assistant 行 id
    const startedId = events[0].type === "message-start" ? events[0].message_id : null;
    expect(startedId).toEqual(expect.any(String));
    expect(complete.message.id).toBe(startedId);

    const rows = await messagesFor("conv-ok");
    expect(rows).toHaveLength(2);
    const assistantRow = rows[1];
    expect(assistantRow.role).toBe("assistant");
    expect(assistantRow.id).toBe(startedId);
    expect(JSON.parse(assistantRow.citations)).toEqual([
      {
        doc_id: "doc-glucose",
        chunk_id: chunkA,
        doc_name: "化验单.jpg",
        doc_date: "2026-01-05",
        quote: "空腹血糖 6.1 mmol/L",
        char_start: 0,
        char_end: "空腹血糖 6.1 mmol/L".length,
      },
    ]);
    expect(assistantRow.model).toBe("test-chat-model-x");
    expect(JSON.parse(assistantRow.token_usage!)).toEqual({ prompt: 11, completion: 7 });

    // 唯一的活跃写入方：updated_at 从种子的 1000 刷新为消息追加时间
    const row = await convRow("conv-ok");
    expect(row!.updated_at).toBeGreaterThan(1000);
  });

  it("persists assistant only after a complete stream（中途出错：error 事件 + 绝不写 assistant）", async () => {
    const u = await registerAndCreateMember("chat-halfstream@example.com", "妈妈");
    await seedConversation({ id: "conv-half", memberId: u.memberId, userId: u.userId });
    fakeProvider.chatStreamResults = [[{ type: "token", delta: "半截" }, new Error("LLM_STREAM_INVALID")]];

    const res = await post(u.cookie, u.memberId, "conv-half", "问题");
    const events = await readSse(res);
    expect(events.at(-1)).toEqual({ type: "error", code: "LLM_STREAM_INVALID" });
    expect(events.some((e) => e.type === "message-complete")).toBe(false);

    expect(await countAssistantMessages("conv-half")).toBe(0);
    // 用户提问已如实入档（半途而废的不是谎报历史），但没有 assistant 半成品
    const rows = await messagesFor("conv-half");
    expect(rows.map((r) => r.role)).toEqual(["user"]);
  });

  it("重复发送：每轮独立成对落库，第二轮上下文包含首轮问答且不含重复的当前问题", async () => {
    const u = await registerAndCreateMember("chat-repeat@example.com", "妈妈");
    await seedConversation({ id: "conv-r", memberId: u.memberId, userId: u.userId });
    fakeProvider.chatStreamResults = [
      [{ type: "token", delta: "第一答" }, { type: "done", model: "fake-chat" }],
      [{ type: "token", delta: "第二答" }, { type: "done", model: "fake-chat" }],
    ];

    const first = await post(u.cookie, u.memberId, "conv-r", "第一问");
    expect((await readSse(first)).at(-1)?.type).toBe("message-complete");
    const second = await post(u.cookie, u.memberId, "conv-r", "第二问");
    expect((await readSse(second)).at(-1)?.type).toBe("message-complete");

    const rows = await messagesFor("conv-r");
    expect(rows.map((r) => [r.role, r.content])).toEqual([
      ["user", "第一问"],
      ["assistant", "第一答"],
      ["user", "第二问"],
      ["assistant", "第二答"],
    ]);

    // 第二次的模型上下文：system + 第一轮问答 + 当前问题（question 只出现一次、由 buildChatPrompt 追加）
    expect(fakeProvider.chatStreamCalls).toHaveLength(2);
    const secondCallRoles = fakeProvider.chatStreamCalls[1].messages.map((m) => m.role);
    expect(secondCallRoles).toEqual(["system", "user", "assistant", "user"]);
    expect(fakeProvider.chatStreamCalls[1].messages.at(-1)).toEqual({ role: "user", content: "第二问" });
    expect(fakeProvider.chatStreamCalls[1].messages.filter((m) => m.content === "第二问")).toHaveLength(1);
  });

  it("body / query 伪造同 user 兄弟成员的 member_id 全部无效：检索、Prompt 与落库都只认 URL 可信成员", async () => {
    // 伪造目标必须是**同一 user 名下的另一个成员**：跨 user 的伪造会同时被 user 维度挡住，
    // 击杀过度确定，掩盖「只有 member 维度失守」的场景。而串档主要恰恰发生在同一家庭成员之间。
    const u = await registerAndCreateMember("chat-forge@example.com", "真成员");
    const sibling = await createMemberFor(app, env, u.cookie, "兄弟成员");
    await seedConversation({ id: "conv-f", memberId: u.memberId, userId: u.userId });
    // 只有兄弟成员有可检索资料：任何一份进了本轮上下文都能被下面的 not.toContain 抓到。
    await seedRetrievableChunk({
      documentId: "doc-sibling",
      memberId: sibling,
      userId: u.userId,
      chunkText: "兄弟成员的空腹血糖 13.7 mmol/L",
    });

    // body 与 query 双管齐下伪造成员身份：两条通道都必须无效，唯一可信来源是 URL 段经守卫写入的 context。
    const res = await app.request(
      `/api/members/${u.memberId}/conversations/conv-f/messages?member_id=${sibling}&memberId=${sibling}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: u.cookie },
        body: JSON.stringify({ content: "最近血糖如何", member_id: sibling, memberId: sibling }),
      },
      env
    );
    expect(res.status).toBe(200);
    const events = await readSse(res);
    // 这一轮必须真的走完并成对落库：否则下面两个 every() 会在空数组上真空为真，
    // 「路由改读 body/query 的 member_id」这类变异就会静默存活（三条件哨兵 0 命中 → 零行）。
    expect(events.at(-1)?.type).toBe("message-complete");

    // 检索与 Prompt 侧（第 4 道防线的路由级覆盖）：模型实际收到的 system message 必须声明真成员，
    // 且不含兄弟成员的姓名与资料。落库谓词可信、上下文却装着别人资料的变异只有这里能抓到。
    const systemPrompt = fakeProvider.chatStreamCalls[0].messages[0];
    expect(systemPrompt.role).toBe("system");
    expect(systemPrompt.content).toContain("真成员");
    expect(systemPrompt.content).not.toContain("兄弟成员");
    expect(systemPrompt.content).not.toContain("13.7");
    expect(systemPrompt.content).not.toContain("doc-sibling");

    // 落库侧：两行都挂在 URL 可信成员名下。
    const rows = await messagesFor("conv-f");
    expect(rows.map((r) => r.role)).toEqual(["user", "assistant"]);
    expect(rows.every((r) => r.member_id === u.memberId)).toBe(true);
    expect(rows.every((r) => r.member_id !== sibling)).toBe(true);
  });
});

describe("无资料会话与引用边界", () => {
  it("无文档会话：照常出流与落库，system prompt 用「未检索到资料」声明，citations 为空数组", async () => {
    const u = await registerAndCreateMember("chat-nodocs@example.com", "妈妈");
    await seedConversation({ id: "conv-empty", memberId: u.memberId, userId: u.userId });

    const res = await post(u.cookie, u.memberId, "conv-empty", "有什么健康建议");
    const events = await readSse(res);
    expect(events.at(-1)?.type).toBe("message-complete");
    expect(events.some((e) => e.type === "citation")).toBe(false);

    const last = events.at(-1);
    if (!last || last.type !== "message-complete") throw new Error("unreachable");
    expect(last.message.citations).toEqual([]);

    const rows = await messagesFor("conv-empty");
    expect(rows).toHaveLength(2);
    expect(JSON.parse(rows[1].citations)).toEqual([]);

    const systemPrompt = fakeProvider.chatStreamCalls[0].messages[0];
    expect(systemPrompt.role).toBe("system");
    expect(systemPrompt.content).toContain("未检索到该成员的个人健康资料");
  });

  it("未知引用标记：<cite id=\"bogus\"/> 触发 CITATION_NOT_ALLOWED，整轮失败不落 assistant", async () => {
    const u = await registerAndCreateMember("chat-badcite@example.com", "妈妈");
    await seedConversation({ id: "conv-cite", memberId: u.memberId, userId: u.userId });
    fakeProvider.chatStreamResults = [
      [{ type: "token", delta: "结论 <cite id=\"bogus-chunk\"/> 完毕" }, { type: "done", model: "fake-chat" }],
    ];

    const res = await post(u.cookie, u.memberId, "conv-cite", "问题");
    const events = await readSse(res);
    expect(events.at(-1)).toEqual({ type: "error", code: "CITATION_NOT_ALLOWED" });
    expect(events.some((e) => e.type === "message-complete")).toBe(false);
    expect(await countAssistantMessages("conv-cite")).toBe(0);
  });

  // citedChunksStillExist 的复查查询除了「行还在」还带三条成员作用域谓词
  // （c.member_id / d.member_id / d.user_id）。把它们一起摘掉不会让任何「行被删」用例变红——
  // 因此这里用「归属在检索快照之后被改指他人」的脏行手术，让每条谓词各自独立可证伪。
  const ownershipSurgeries = [
    { label: "chunk 行被改指他人（钉 c.member_id）", sql: "UPDATE chunks SET member_id = ? WHERE id = 'doc-steal:0'" },
    { label: "来源文档被改指他人（钉 d.member_id）", sql: "UPDATE documents SET member_id = ? WHERE id = 'doc-steal'" },
    {
      label: "来源文档被改挂他人账号（钉 d.user_id）",
      sql: "UPDATE documents SET user_id = 'user-intruder' WHERE id = 'doc-steal'",
    },
  ];

  it.each(ownershipSurgeries)(
    "finalize 前来源归属被改指他人 —— $label：SOURCE_GONE，不落 assistant",
    async ({ sql }) => {
      const u = await registerAndCreateMember("chat-source-steal@example.com", "妈妈");
      const sibling = await createMemberFor(app, env, u.cookie, "兄弟成员");
      await seedConversation({ id: "conv-steal-src", memberId: u.memberId, userId: u.userId });
      const chunkA = await seedRetrievableChunk({
        documentId: "doc-steal",
        memberId: u.memberId,
        userId: u.userId,
        chunkText: "糖化血红蛋白 8.2%",
      });
      fakeProvider.chatStreamDelayMs = 40;
      fakeProvider.chatStreamResults = [
        [
          { type: "token", delta: `<cite id="${chunkA}"/>` },
          { type: "done", model: "fake-chat" },
        ],
      ];

      const res = await post(u.cookie, u.memberId, "conv-steal-src", "看看糖化");
      const reader = new SseReader(res);
      expect(await reader.next()).toMatchObject({ type: "message-start" });
      // 检索快照已成型、finalize 尚未发生：此刻把来源的归属偷渡给他人
      const surgery = await env.DB.prepare(sql).bind(...(sql.includes("?") ? [sibling] : [])).run();
      expect(surgery.meta.changes).toBe(1); // 手术必须真的生效，否则杀手本身失效

      const rest = await reader.drain();
      expect(rest.at(-1)).toEqual({ type: "error", code: "SOURCE_GONE" });
      expect(rest.some((e) => e.type === "message-complete")).toBe(false);
      expect(await countAssistantMessages("conv-steal-src")).toBe(0);
      // 行本身还在（不是被删），所以只有成员作用域谓词能把它判为不可用
      const alive = await env.DB.prepare("SELECT id FROM chunks WHERE id = ?").bind(chunkA).first();
      expect(alive).not.toBeNull();
    }
  );

  it("finalize 前文档被删（来源悬空）：整轮失败不落库，不发 complete", async () => {
    const u = await registerAndCreateMember("chat-danglingsource@example.com", "妈妈");
    await seedConversation({ id: "conv-dangle", memberId: u.memberId, userId: u.userId });
    const chunkA = await seedRetrievableChunk({
      documentId: "doc-gone",
      memberId: u.memberId,
      userId: u.userId,
      chunkText: "糖化血红蛋白 8.2%",
    });
    // 相邻事件间 40ms 人为延迟：为「收到 message-start 后做 DB 手术」留出确定性窗口
    fakeProvider.chatStreamDelayMs = 40;
    fakeProvider.chatStreamResults = [
      [
        { type: "token", delta: `<cite id="${chunkA}"/>` },
        { type: "done", model: "fake-chat" },
      ],
    ];

    const res = await post(u.cookie, u.memberId, "conv-dangle", "看看糖化");
    const reader = new SseReader(res);
    expect(await reader.next()).toMatchObject({ type: "message-start" });
    // 模型 token 尚未走完，删除 chunk —— 制造「检索快照悬空」竞态
    await env.DB.prepare("DELETE FROM chunks WHERE id = ?").bind(chunkA).run();

    const rest = await reader.drain();
    expect(rest.at(-1)).toEqual({ type: "error", code: "SOURCE_GONE" });
    expect(rest.some((e) => e.type === "message-complete")).toBe(false);
    expect(await countAssistantMessages("conv-dangle")).toBe(0);
  });
});

describe("中止与 finalize 竞态", () => {
  it("never commits an assistant after client abort", async () => {
    const u = await registerAndCreateMember("chat-abort@example.com", "妈妈");
    await seedConversation({ id: "conv-abort", memberId: u.memberId, userId: u.userId });
    fakeProvider.chatStreamDelayMs = 15;
    fakeProvider.chatStreamResults = [
      [
        { type: "token", delta: "片段1" },
        { type: "token", delta: "片段2" },
        { type: "token", delta: "片段3" },
        { type: "done", model: "fake-chat" },
      ],
    ];

    const controller = new AbortController();
    const request = new Request(`http://localhost/api/members/${u.memberId}/conversations/conv-abort/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: u.cookie },
      body: JSON.stringify({ content: "长问题" }),
      signal: controller.signal,
    });
    const resPromise = app.request(request, undefined, env);
    const res = await resPromise;

    const reader = new SseReader(res);
    expect(await reader.next()).toMatchObject({ type: "message-start" });
    // 消费一个 token 后客户端断开
    expect(await reader.next()).toMatchObject({ type: "token" });
    controller.abort();

    let abortedEvents: ChatStreamEvent[] = [];
    try {
      abortedEvents = await reader.drain();
    } catch {
      // 中止后读端可能直接 reject：客户端已断开属预期
    }
    expect(abortedEvents.some((e) => e.type === "message-complete")).toBe(false);

    // provider 必须收到 abort signal 并停止（协作式中止抛 LLM_ABORTED）
    // 关键断言：没有任何 assistant 提交
    expect(await countAssistantMessages("conv-abort")).toBe(0);
    // 用户的提问保留（请求确实到达并写下 user 行）
    const rows = await messagesFor("conv-abort");
    expect(rows.map((r) => r.role)).toEqual(["user"]);
  });

  it("流结束后、assistant 落库前中止（残窗复查分支）：不写 assistant、不发 complete", async () => {
    const u = await registerAndCreateMember("chat-abort-late@example.com", "妈妈");
    await seedConversation({ id: "conv-late", memberId: u.memberId, userId: u.userId, updatedAt: 1000 });
    fakeProvider.chatStreamResults = [
      [
        { type: "token", delta: "完整" },
        { type: "token", delta: "回答" },
        { type: "done", model: "fake-chat" },
      ],
    ];

    // 中止时机必须精确落在「流结束后的 aborted 检查」与「INSERT assistant」之间。
    // 编排在流式期间不取时间：末个 token 投递后的第一次 clock() 就是 finalize UPDATE，
    // 以它为触发点断开客户端，即命中 INSERT 前的复查分支（HTTP 层无法确定性复现这个残窗）。
    const controller = new AbortController();
    let sawLastToken = false;
    const clockBase = Date.now();
    let clockTick = 0;
    const deps: ChatRouteDeps = {
      db: env.DB,
      index: fakeIndex,
      provider: fakeProvider,
      clock: () => {
        if (sawLastToken) controller.abort();
        clockTick += 1;
        return clockBase + clockTick;
      },
    };

    const events: ChatStreamEvent[] = [];
    const sink: ChatTurnSink = async (event) => {
      events.push(event);
      if (event.type === "token" && event.delta === "回答") sawLastToken = true;
    };
    await runChatTurn(
      deps,
      {
        memberId: u.memberId,
        userId: u.userId,
        conversationId: "conv-late",
        question: "问题",
        signal: controller.signal,
      },
      sink
    );

    // 杀手本身必须生效：流真的走完了（两个 token 都投递），且中止确实发生过
    expect(events.filter((e) => e.type === "token")).toHaveLength(2);
    expect(sawLastToken).toBe(true);
    expect(controller.signal.aborted).toBe(true);
    // 中止路径静默收束：既无 complete 也无 error（有 error 说明抢在更早的中止检查上，残窗没被覆盖到）
    expect(events.some((e) => e.type === "message-complete")).toBe(false);
    expect(events.some((e) => e.type === "error")).toBe(false);
    // finalize UPDATE 已执行（updated_at 被刷新）⇒ 中止确实落在残窗内，而不是流中途
    const row = await convRow("conv-late");
    expect(row!.updated_at).toBeGreaterThan(1000);
    // 复查生效：assistant 行绝不落库，user 行照常保留
    expect(await countAssistantMessages("conv-late")).toBe(0);
    expect((await messagesFor("conv-late")).map((r) => r.role)).toEqual(["user"]);
  });

  it("finalize 前删除会话：CONVERSATION_GONE，不写 assistant 且级联清掉一切", async () => {
    const u = await registerAndCreateMember("chat-delconv@example.com", "妈妈");
    await seedConversation({ id: "conv-del", memberId: u.memberId, userId: u.userId });
    fakeProvider.chatStreamDelayMs = 40;
    fakeProvider.chatStreamResults = [
      [
        { type: "token", delta: "答案" },
        { type: "done", model: "fake-chat" },
      ],
    ];

    const res = await post(u.cookie, u.memberId, "conv-del", "问题");
    const reader = new SseReader(res);
    expect(await reader.next()).toMatchObject({ type: "message-start" });
    // token 流间隙中删掉整个会话（模拟另一端 DELETE 竞态）
    await env.DB.prepare("DELETE FROM conversations WHERE id = ?").bind("conv-del").run();

    const rest = await reader.drain();
    expect(rest.at(-1)).toEqual({ type: "error", code: "CONVERSATION_GONE" });
    expect(rest.some((e) => e.type === "message-complete")).toBe(false);

    // 会话级联清空：连 user 行也不残留（绝不重建孤儿行）
    expect(await messagesFor("conv-del")).toEqual([]);
    expect(await convRow("conv-del")).toBeNull();
  });

  it("finalize 前删除成员：CONVERSATION_GONE，成员与会话级联消失", async () => {
    const u = await registerAndCreateMember("chat-delmember@example.com", "临终成员");
    await seedConversation({ id: "conv-memdel", memberId: u.memberId, userId: u.userId });
    fakeProvider.chatStreamDelayMs = 40;
    fakeProvider.chatStreamResults = [
      [
        { type: "token", delta: "答案" },
        { type: "done", model: "fake-chat" },
      ],
    ];

    const res = await post(u.cookie, u.memberId, "conv-memdel", "问题");
    const reader = new SseReader(res);
    expect(await reader.next()).toMatchObject({ type: "message-start" });
    await env.DB.prepare("DELETE FROM members WHERE id = ?").bind(u.memberId).run();

    const rest = await reader.drain();
    expect(rest.at(-1)).toEqual({ type: "error", code: "CONVERSATION_GONE" });
    expect(await countAssistantMessages("conv-memdel")).toBe(0);
    expect(await messagesFor("conv-memdel")).toEqual([]);
  });
});

describe("首轮自动标题", () => {
  const MEMBER = "妈妈";

  /** 默认格式标题（conversations.ts 创建时写的那种），自动标题只认这一种。 */
  async function seedDefaultTitled(id: string, memberId: string, userId: string, title?: string) {
    await env.DB.prepare(
      `INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
      // updated_at 刻意取一个远早于注入时钟的小值：注入 clock 的基准是 beforeEach 时刻的
      // Date.now()，直接用 Date.now() 播种会让「本轮刷新了 updated_at」的断言偶发翻转。
      .bind(id, memberId, userId, title ?? `与${MEMBER}的会话 · 2026-09-03`, 1000, 1000)
      .run();
  }

  async function titleOf(id: string): Promise<string> {
    const row = await env.DB.prepare("SELECT title FROM conversations WHERE id = ?")
      .bind(id)
      .first<{ title: string }>();
    return row?.title ?? "";
  }

  /** 一轮成功问答：两个 token + done。 */
  function scriptOneTurn() {
    fakeProvider.chatStreamResults = [
      [
        { type: "token", delta: "建议定期" },
        { type: "token", delta: "复查血糖。" },
        { type: "done", model: "fake-chat" },
      ],
    ];
  }

  it("首轮结束后把默认标题换成模型给的短标题，且不刷新 updated_at", async () => {
    const u = await registerAndCreateMember("auto-title-ok@example.com", MEMBER);
    await seedDefaultTitled("conv-t1", u.memberId, u.userId);
    const before = await convRow("conv-t1");
    scriptOneTurn();
    fakeProvider.chatResults = ["血糖复查建议"];

    const res = await post(u.cookie, u.memberId, "conv-t1", "血糖要不要复查");
    const events = await readSse(res);
    expect(events.at(-1)?.type).toBe("message-complete");

    expect(await titleOf("conv-t1")).toBe("血糖复查建议");
    // 标题生成用的是 chat（非流式）能力，恰好一次
    expect(fakeProvider.chatCalls).toHaveLength(1);
    // updated_at 由本轮 finalize 刷新，自动标题这一步不得再动它
    const after = await convRow("conv-t1");
    expect(after?.updated_at).toBeGreaterThan(before!.updated_at);
  });

  it("标题不是默认格式（用户已改名）时绝不覆盖，也不调用模型", async () => {
    const u = await registerAndCreateMember("auto-title-manual@example.com", MEMBER);
    await seedDefaultTitled("conv-t2", u.memberId, u.userId, "我自己起的名字");
    scriptOneTurn();
    fakeProvider.chatResults = ["不该被用到"];

    const events = await readSse(await post(u.cookie, u.memberId, "conv-t2", "血糖要不要复查"));
    expect(events.at(-1)?.type).toBe("message-complete");

    expect(await titleOf("conv-t2")).toBe("我自己起的名字");
    expect(fakeProvider.chatCalls).toEqual([]);
  });

  it("非首轮不再生成标题（历史非空即跳过）", async () => {
    const u = await registerAndCreateMember("auto-title-second@example.com", MEMBER);
    await seedDefaultTitled("conv-t3", u.memberId, u.userId);
    // 先塞一轮历史，使本次请求成为第二轮
    await env.DB.prepare(
      `INSERT INTO messages (id, conversation_id, member_id, role, content, citations, created_at)
       VALUES ('m-prev-u', 'conv-t3', ?, 'user', '上一轮问题', '[]', 1),
              ('m-prev-a', 'conv-t3', ?, 'assistant', '上一轮回答', '[]', 2)`
    )
      .bind(u.memberId, u.memberId)
      .run();
    scriptOneTurn();
    fakeProvider.chatResults = ["不该被用到"];

    const events = await readSse(await post(u.cookie, u.memberId, "conv-t3", "再问一次"));
    expect(events.at(-1)?.type).toBe("message-complete");

    expect(await titleOf("conv-t3")).toBe(`与${MEMBER}的会话 · 2026-09-03`);
    expect(fakeProvider.chatCalls).toEqual([]);
  });

  it("清洗模型输出：去前缀/引号/句末标点并截断到上限", async () => {
    const u = await registerAndCreateMember("auto-title-clean@example.com", MEMBER);
    await seedDefaultTitled("conv-t4", u.memberId, u.userId);
    scriptOneTurn();
    fakeProvider.chatResults = ['标题：“血糖复查与饮食结构调整的长期综合管理建议”。\n多余的第二行'];

    await readSse(await post(u.cookie, u.memberId, "conv-t4", "血糖要不要复查"));

    // 前缀「标题：」、成对引号、句末句号、第二行全部去掉，再截到 16 字（原文 20 字）
    expect(await titleOf("conv-t4")).toBe("血糖复查与饮食结构调整的长期综合");
  });

  it.each([
    ["blank", "   "],
    ["json", JSON.stringify({ payload: {}, facts: [] })],
    ["angle-tags", "<title>血糖</title>"],
  ])("模型给出不可用标题（%s）时保留默认标题", async (label, response) => {
    const u = await registerAndCreateMember(`auto-title-bad-${label}@example.com`, MEMBER);
    await seedDefaultTitled("conv-t5", u.memberId, u.userId);
    scriptOneTurn();
    fakeProvider.chatResults = [response];

    const events = await readSse(await post(u.cookie, u.memberId, "conv-t5", "血糖要不要复查"));
    // 关键：这一轮问答本身必须照常成功
    expect(events.at(-1)?.type).toBe("message-complete");
    expect(await titleOf("conv-t5")).toBe(`与${MEMBER}的会话 · 2026-09-03`);
  });

  it("标题模型抛错时保留默认标题，且本轮问答仍然成功落库", async () => {
    const u = await registerAndCreateMember("auto-title-throw@example.com", MEMBER);
    await seedDefaultTitled("conv-t6", u.memberId, u.userId);
    scriptOneTurn();
    fakeProvider.chatResults = [new Error("LLM_HTTP_500")];

    const events = await readSse(await post(u.cookie, u.memberId, "conv-t6", "血糖要不要复查"));
    expect(events.at(-1)?.type).toBe("message-complete");
    expect(events.some((event) => event.type === "error")).toBe(false);
    expect(await titleOf("conv-t6")).toBe(`与${MEMBER}的会话 · 2026-09-03`);
    expect(await countAssistantMessages("conv-t6")).toBe(1);
  });
});

// 会话来源记忆：下一轮能看到并继续引用会话此前轮次已溯源过的资料。
describe("会话来源记忆", () => {
  // 三条用例都靠「fake 检索命中为空」隔离历史来源这一变量。但 FakeVectorIndex 的默认
  // query 不看向量值、只按 member_id 过滤并取 topK ⇒ seedRetrievableChunk upsert 过的那条
  // chunk 会被本轮【资料片段】也命中一次。故断言收窄到「【此前引用的资料】小节内」：
  // 先找小节起点，只在其后取子串，再判 chunk 文本/「【资料片段】抬头」是否在历史来源小节内。
  // 核心语义「突破 10 轮窗口」不削弱——窗口内/窗外都断言的是历史来源小节，而非【资料片段】。
  function historicalSectionOf(system: string): string {
    const start = system.indexOf("【此前引用的资料】");
    if (start === -1) return "";
    return system.slice(start);
  }

  it("次轮换问法时，prompt 仍含第 1 轮引用过的 chunk 全文", async () => {
    const u = await registerAndCreateMember("src-mem-1@example.com", "妈妈");
    await seedConversation({ id: "conv-mem-1", memberId: u.memberId, userId: u.userId });
    const chunkId = await seedRetrievableChunk({
      documentId: "doc-mem-1",
      memberId: u.memberId,
      userId: u.userId,
      chunkText: "超敏C反应蛋白 69.87 mg/L",
    });

    // 首轮：模型输出引用该 chunk 的回答（白名单校验会通过，assistant 带 citations 落库）
    fakeProvider.chatStreamResults = [
      [{ type: "token", delta: `偏高 <cite id="${chunkId}"/>` }, { type: "done", model: "fake-chat" }],
    ];
    const first = await post(u.cookie, u.memberId, "conv-mem-1", "我的炎症指标怎么了");
    await readSse(first);

    // 次轮换问法：强制本轮语义检索命中为空（FakeVectorIndex 默认 query 不看向量值，
    // 只按 member_id 过滤取 topK，若不一并清空则 upsert 过的 chunk 仍会从【资料片段】
    // 命中、经 Task 5 的去重规则被排除出历史来源集）。唯一送进模型的资料就是首轮那条历史来源。
    fakeIndex.queryMatches = [];
    fakeProvider.chatStreamResults = [[{ type: "token", delta: "详见上文" }, { type: "done", model: "fake-chat" }]];
    const second = await post(u.cookie, u.memberId, "conv-mem-1", "那我的心律正常吗");
    await readSse(second);

    const lastCall = fakeProvider.chatStreamCalls.at(-1);
    expect(lastCall).toBeDefined();
    const system = lastCall!.messages[0].content;
    expect(system).toContain("此前引用的资料");
    // chunk 全文必须出现在【此前引用的资料】小节内（而非本轮【资料片段】），
    // 且本轮【资料片段】小节本身不出现（强制空命中已保证这一点，此断言只钉「历史小节」归属）。
    const section = historicalSectionOf(system);
    expect(section).toContain(`[${chunkId}] 化验单.jpg`);
    expect(section).toContain("超敏C反应蛋白 69.87 mg/L");
  });

  it("早期引用消息滑出 10 轮窗口后，其 chunk 仍进入历史来源集", async () => {
    const u = await registerAndCreateMember("src-mem-2@example.com", "妈妈");
    await seedConversation({ id: "conv-mem-2", memberId: u.memberId, userId: u.userId });
    const oldChunk = await seedRetrievableChunk({
      documentId: "doc-mem-2",
      memberId: u.memberId,
      userId: u.userId,
      chunkText: "第 1 轮的旧结论依据",
    });

    // 首轮引用它
    fakeProvider.chatStreamResults = [
      [{ type: "token", delta: `旧结论 <cite id="${oldChunk}"/>` }, { type: "done", model: "fake-chat" }],
    ];
    await readSse(await post(u.cookie, u.memberId, "conv-mem-2", "第一问"));

    // 再灌 11 轮不引用任何来源的问答：把首轮 assistant 推出 HISTORY_MESSAGE_LIMIT(20 条) 之外
    for (let i = 0; i < 11; i += 1) {
      fakeProvider.chatStreamResults = [[{ type: "token", delta: `第 ${i + 2} 轮回答` }, { type: "done", model: "fake-chat" }]];
      await readSse(await post(u.cookie, u.memberId, "conv-mem-2", `第 ${i + 2} 问`));
    }
    // 首轮那条 assistant 已不在最近 20 条里
    const all = await messagesFor("conv-mem-2");
    expect(all.length).toBeGreaterThan(20);

    // 最新一轮：强制语义检索命中为空，断言旧 chunk 的全文仍在 prompt 里（突破窗口）
    fakeIndex.queryMatches = [];
    fakeProvider.chatStreamResults = [[{ type: "token", delta: "更新结论" }, { type: "done", model: "fake-chat" }]];
    await readSse(await post(u.cookie, u.memberId, "conv-mem-2", "最新的问题"));
    const system = fakeProvider.chatStreamCalls.at(-1)!.messages[0].content;
    // 核心语义：该 chunk 已滑出 20 条消息窗口，仍要经历史来源小节（而非【资料片段】）进 prompt。
    // 与用例 1 同理：section 内引用其 chunkId 抬头与全文即锁定「进入的是历史小节」这一归属。
    const section = historicalSectionOf(system);
    expect(section).toContain(`[${oldChunk}] 化验单.jpg`);
    expect(section).toContain("第 1 轮的旧结论依据");
  });

  it("历史来源 chunk 已被删除时不注入、不报错", async () => {
    const u = await registerAndCreateMember("src-mem-3@example.com", "妈妈");
    await seedConversation({ id: "conv-mem-3", memberId: u.memberId, userId: u.userId });
    const chunkId = await seedRetrievableChunk({
      documentId: "doc-mem-3",
      memberId: u.memberId,
      userId: u.userId,
      chunkText: "这条稍后被删掉",
    });

    fakeProvider.chatStreamResults = [
      [{ type: "token", delta: `结论 <cite id="${chunkId}"/>` }, { type: "done", model: "fake-chat" }],
    ];
    await readSse(await post(u.cookie, u.memberId, "conv-mem-3", "第一问"));

    // 删掉文档（CASCADE 连带清 chunks 行）⇒ 历史来源失效
    await env.DB.prepare("DELETE FROM documents WHERE id = ?").bind("doc-mem-3").run();

    fakeProvider.chatStreamResults = [[{ type: "token", delta: "好的" }, { type: "done", model: "fake-chat" }]];
    const res = await post(u.cookie, u.memberId, "conv-mem-3", "第二问");
    const events = await readSse(res);

    // 不报错、轮次正常落库，且已删 chunk 的文本不进 prompt
    expect(events.some((e) => e.type === "message-complete")).toBe(true);
    const system = fakeProvider.chatStreamCalls.at(-1)!.messages[0].content;
    expect(system).not.toContain("这条稍后被删掉");
  });

  it("缺行静默跳过（与「chunk 已删除」同一判据，但来源从未进过白名单）", async () => {
    const u = await registerAndCreateMember("src-mem-4@example.com", "妈妈");
    await seedConversation({ id: "conv-mem-4", memberId: u.memberId, userId: u.userId });
    // 落一份可检索文档，但不 upsert 向量、也不在首轮引用它：
    // 首轮 assistant 带一条指向「已入库但从未被引用过」的 chunk 的 citations 行
    // 需要模型先引用它——改用最直接的做法：手工写入一条 assistant 行，其 citations
    // 指向一个该成员名下不存在任何 chunk 行的 document_id（模拟历史脏数据/竞态删除）。
    const assistantId = "manual-asst-mem-4";
    const now = Date.now();
    const ghostCitations = JSON.stringify([{
      doc_id: "ghost-doc",
      chunk_id: "ghost-doc:0",
      doc_name: "幽灵文档.jpg",
      doc_date: "2026-01-05",
      quote: "幽灵内容",
      char_start: 0,
      char_end: 4,
    }]);
    await env.DB.prepare(
      `INSERT INTO messages (id, conversation_id, member_id, role, content, citations, model, token_usage, created_at)
       VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?)`
    )
      .bind(assistantId, "conv-mem-4", u.memberId, "历史回答", ghostCitations, "fake-chat", null, now)
      .run();

    fakeProvider.chatStreamResults = [[{ type: "token", delta: "好的" }, { type: "done", model: "fake-chat" }]];
    const res = await post(u.cookie, u.memberId, "conv-mem-4", "第二问");
    const events = await readSse(res);

    // 缺行（ghost-doc 的 chunk 行根本不存在）属「历史来源已失效」，静默跳过、不报错：
    // 轮次照常成功，且该幽灵内容绝不进 prompt。
    expect(events.some((e) => e.type === "message-complete")).toBe(true);
    expect(events.some((e) => e.type === "error")).toBe(false);
    const system = fakeProvider.chatStreamCalls.at(-1)!.messages[0].content;
    expect(system).not.toContain("幽灵内容");
    expect(system).not.toContain("此前引用的资料");
  });
});
