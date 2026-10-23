import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { ChatStreamEvent, Citation, Message, TokenUsage } from "@medory/shared";
import { sendMessageSchema, parseCitationsLoose } from "@medory/shared";
import type { AppEnv, ChatRouteDeps, Env } from "../types";
import { requireMemberAccess } from "../middleware/require-member-access";
import { requireConversationAccess } from "../middleware/require-conversation-access";
import { CrossMemberLeakError, type RetrievalChunk, retrieve } from "../services/retrieval";
import { buildChatPrompt } from "../services/chat-context";
import { AUTO_TITLE_MAX_CHARS, buildTitlePrompt } from "../prompts/chat";
import { parseCitationMarkers } from "../services/citations";
import { createLLMProvider } from "../services/llm/config";
import type { VectorIndex } from "../services/vector-index";
import { collectSessionChunkIds, loadHistoricalSources } from "../services/source-memory";
import { enforceRateLimit } from "../services/rate-limit";

// 消息 SSE 路由与问答编排（任务 7）：user 行原子写入 → 三层检索 → 流式 LLM →
// 引用白名单解析 → assistant 原子落库，全程只发共享 ChatStreamEvent 帧。
//
// 第一性约束（规格 3.2）：memberId/conversationId 只来自 requireMemberAccess /
// requireConversationAccess 写入的可信 context；body 里出现的任何成员/资源身份一律忽略
// （sendMessageSchema strip 掉未知键）。任何隔离失败都宁可报错，绝不静默降级继续回答。

export const chat = new Hono<AppEnv>();

/**
 * 生产装配（brief 步骤 5）：与 queue.ts 的 QueueDeps 同一依赖注入思路。
 * 测试通过 env.CHAT_ROUTE_DEPS 覆盖为 fake provider/index/clock，绝不真实外呼。
 * VECTORIZE 的桥接与 queue.ts 相同：服务层窄接口 VectorIndex，运行时实现即绑定。
 */
export function createChatRouteDeps(env: Env): ChatRouteDeps {
  return {
    db: env.DB,
    index: env.VECTORIZE as unknown as VectorIndex,
    provider: createLLMProvider(env),
    clock: () => Date.now(),
  };
}

/**
 * 稳定错误码形态：provider / 服务层抛出的 Error 若 message 本身就是一个稳定码
 * （LLM_STREAM_INVALID、MEMBER_NOT_FOUND、CITATION_NOT_ALLOWED…）才允许原样下发；
 * 其余一律折算 LLM_INTERNAL。绝不把 err 对象（CrossMemberLeakError 的字段含成员 id）、
 * 模型文本或患者数据放进 error 事件——error 事件的唯一载荷是 code 字符串。
 */
const STABLE_CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/;

function errorCodeOf(err: unknown): string {
  if (err instanceof CrossMemberLeakError) return "CROSS_MEMBER_LEAK";
  if (err instanceof Error && STABLE_CODE_PATTERN.test(err.message)) return err.message;
  return "LLM_INTERNAL";
}

export interface ChatTurnArgs {
  memberId: string;
  userId: string;
  conversationId: string;
  question: string;
  /** 与客户端断开联动的中止信号：传播给 chatStream，并抑制中止后的持久化。 */
  signal?: AbortSignal;
}

/** SSE 事件出口。路由侧包一层「死连接吞错」，service 侧直接 await 即可。 */
export type ChatTurnSink = (event: ChatStreamEvent) => Promise<void>;

interface HistoryRow {
  id: string;
  conversation_id: string;
  member_id: string;
  role: "user" | "assistant";
  content: string;
  citations: string;
  created_at: number;
}

/** 正则元字符转义：成员名是用户自由输入，可能含 `.`、`(`、`*` 等。 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 是否仍是 conversations.ts 创建时写入的默认标题（`与{成员名}的会话 · YYYY-MM-DD`）。
 * 这是「用户没手动命名过」的唯一判据——没有独立的 title_source 列，也不该为此加一列。
 * 日期必须按模式匹配而不是与今天比对：会话可能是几天前建的。
 */
function isDefaultConversationTitle(title: string, memberName: string): boolean {
  return new RegExp(`^与${escapeRegExp(memberName)}的会话 · \\d{4}-\\d{2}-\\d{2}$`).test(title);
}

/**
 * 把模型返回的标题收拾成能直接落库的形态。模型即便被明确要求也常带引号、
 * 「标题：」前缀、句末标点或换行，而这里的输出直接进 conversations.title。
 * 收拾不出有效内容就返回 null（调用方保持默认标题）。
 */
function sanitizeAutoTitle(raw: string): string | null {
  const firstLine = raw.trim().split("\n")[0] ?? "";
  const title = firstLine
    .replace(/^(标题|会话标题|title)\s*[:：]\s*/i, "")
    .replace(/^[“"'「『《]+|[”"'」』》]+$/g, "")
    .replace(/[。．.!！?？；;、,，]+$/, "")
    .trim()
    .slice(0, AUTO_TITLE_MAX_CHARS);
  if (title.length === 0) return null;
  // 标题里不该出现结构化标记。模型偶尔会回一段 JSON 或带标签的内容，截断后落进
  // 侧栏就是一行乱码；宁可保留默认标题，也不要写一个明显不是标题的值。
  if (/[{}[\]<>"]/.test(title)) return null;
  return title;
}

/**
 * 引用来源是本轮检索的快照：「检索完成 → 模型流式输出」之间存在文档被删除的竞态窗口。
 * 落库前必须复查全部被引用 chunk 仍存在且属于当前成员——悬空来源绝不能进 messages.citations，
 * 否则溯源链路（引用卡片跳转）会指向已不存在的片段。缺失即整轮失败（SOURCE_GONE）。
 */
async function citedChunksStillExist(
  db: D1Database,
  memberId: string,
  userId: string,
  citations: Citation[],
): Promise<boolean> {
  const chunkIds = [...new Set(citations.map((citation) => citation.chunk_id))];
  const rows = await db
    .prepare(
      `SELECT c.id FROM chunks c JOIN documents d ON d.id = c.document_id
       WHERE c.id IN (${chunkIds.map(() => "?").join(", ")})
         AND c.member_id = ? AND d.member_id = ? AND d.user_id = ?`,
    )
    .bind(...chunkIds, memberId, memberId, userId)
    .all<{ id: string }>();
  return rows.results.length === chunkIds.length;
}

/**
 * 单轮问答编排。次序固定且处处 fail closed：
 * ① 读历史（双谓词 + citations 宽松解析）→ ①b/①c 会话级来源记忆（整会话引用过的 chunk
 * 并集回查当前真值，越界即 CrossMemberLeakError 终止，仍在任何模型调用与 user 行落库之前）→
 * ② user 行落库（三条件 UPDATE 兼做删除哨兵）→ ③ 三层检索 +
 * prompt 组装（隔离失败发生在任何模型调用之前）→ ④ message-start + 流式转发 token →
 * ⑤ 引用白名单解析与来源复查 → ⑥ finalize UPDATE 刷 updated_at（再次哨兵）+ assistant 行 →
 * 引用事件 → message-complete。所有失败路径都只发一个稳定码 error 事件且绝不写 assistant。
 */
/**
 * 首轮问答后把默认标题换成一句主题概括（规格外的可用性改进，用户 2026-09-03 指定）。
 *
 * 两个前提同时成立才动手，缺一不可：
 * 1. **这是首轮**（调用方保证 history 为空）——之后每轮都重新总结既费一次模型调用，
 *    也会让侧栏标题在用户眼前反复跳动。
 * 2. **标题仍是创建时的默认格式**（`与{成员名}的会话 · YYYY-MM-DD`）——用户手动改过名
 *    就绝不覆盖。首轮之前就改名的情况因此也被挡住，不只靠「首轮」这一条。
 *
 * 全程静默失败：回答已经落库并发给用户了，标题只是锦上添花。模型抽风、返回空串、
 * 超长、会话已被并发删除，一律保持默认标题，绝不把错误冒泡成 error 事件。
 *
 * 刻意不刷 `updated_at`：它的语义是「最后活跃时间」，本轮的 finalize 已经刷过；
 * 这里再刷一次没有意义（与 PATCH 重命名不动它同一条纪律）。
 */
async function autoTitleFirstTurn(
  deps: ChatRouteDeps,
  args: { memberId: string; userId: string; conversationId: string; memberName: string },
  question: string,
  answer: string,
): Promise<void> {
  const { memberId, userId, conversationId, memberName } = args;
  const row = await deps.db
    .prepare("SELECT title FROM conversations WHERE id = ? AND member_id = ? AND user_id = ?")
    .bind(conversationId, memberId, userId)
    .first<{ title: string }>();
  if (!row || !isDefaultConversationTitle(row.title, memberName)) return;

  const raw = await deps.provider.chat(buildTitlePrompt(question, answer));
  const title = sanitizeAutoTitle(raw);
  if (!title) return;

  await deps.db
    .prepare("UPDATE conversations SET title = ? WHERE id = ? AND member_id = ? AND user_id = ?")
    .bind(title, conversationId, memberId, userId)
    .run();
}

export async function runChatTurn(deps: ChatRouteDeps, args: ChatTurnArgs, sink: ChatTurnSink): Promise<void> {
  const { db } = deps;
  const { memberId, userId, conversationId, question, signal } = args;

  // ---- ① 历史：先读后写，历史天然不含当前问题（buildChatPrompt 自己追加末条 user）----
  let history: Message[];
  try {
    const historyRows = await db
      .prepare(
        `SELECT id, conversation_id, member_id, role, content, citations, created_at
         FROM messages WHERE conversation_id = ? AND member_id = ?
         ORDER BY created_at, id`,
      )
      .bind(conversationId, memberId)
      .all<HistoryRow>();
    history = historyRows.results.map((row) => ({
      id: row.id,
      conversation_id: row.conversation_id,
      member_id: row.member_id,
      role: row.role,
      content: row.content,
      // 历史 citations 宽松解析：坏数据退回 []（该消息无可用来源），绝不让整轮失败。
      citations: parseCitationsLoose(row.citations),
      model: null,
      token_usage: null,
      created_at: row.created_at,
    }));
  } catch (err) {
    await sink({ type: "error", code: errorCodeOf(err) });
    return;
  }

  // ---- ①b/①c 会话级来源记忆：整会话引用过的 chunk 并集（突破 HISTORY_MESSAGE_LIMIT），
  // 回查 chunks 当前真值并做成员归属复核。越界即 CrossMemberLeakError 终止本轮，
  // 与 retrieve() 的断言同属「模型调用之前」的阶段。----
  // 初值 [] 使「①b/①c 被挪进条件分支却忘记 return」这类未来重构不会造成
  // TS 的 use-before-assignment 漏洞：即使赋值分支整体被跳过，也是「无历史来源」
  // 而非未初始化变量的未定义行为。
  let historicalSources: RetrievalChunk[] = [];
  try {
    historicalSources = await loadHistoricalSources(
      db,
      memberId,
      userId,
      collectSessionChunkIds(history),
    );
  } catch (err) {
    await sink({ type: "error", code: errorCodeOf(err) });
    return;
  }

  // ---- ② user 行先于任何模型 token 持久化。三条件 UPDATE 兼做「会话仍在」哨兵：
  // 守卫之后、写入之前会话可能已被并发 DELETE 删除——此时发 CONVERSATION_GONE 收流。----
  try {
    const touch = await db
      .prepare("UPDATE conversations SET updated_at = ? WHERE id = ? AND member_id = ? AND user_id = ?")
      .bind(deps.clock(), conversationId, memberId, userId)
      .run();
    if (!touch.meta.changes) {
      await sink({ type: "error", code: "CONVERSATION_GONE" });
      return;
    }
    const insert = await db
      .prepare(
        `INSERT INTO messages (id, conversation_id, member_id, role, content, citations, created_at)
         VALUES (?, ?, ?, 'user', ?, '[]', ?)`,
      )
      .bind(crypto.randomUUID(), conversationId, memberId, question, deps.clock())
      .run();
    if (!insert.meta.changes) {
      await sink({ type: "error", code: "CONVERSATION_GONE" });
      return;
    }
  } catch (err) {
    await sink({ type: "error", code: errorCodeOf(err) });
    return;
  }

  // ---- ③ 三层检索与上下文组装：画像存在性、facts/语义越界断言都在唯一一次 embedding
  // 之前或紧随其后完成，CrossMemberLeakError 一律终止本轮，绝不带着越界数据调模型。----
  try {
    const retrieval = await retrieve({
      db,
      index: deps.index,
      provider: deps.provider,
      memberId,
      userId,
      question,
    });
    const context = buildChatPrompt({ member: retrieval.member, retrieval, history, question, historicalSources });

    // 客户端已断开：不再开始模型轮。步骤 ② 的 user 行已按规格入档（提问如实记录，中止不回删），
    // 此处的语义是「不再追加 assistant 行、不发 message-complete」，而非「本轮零写入」。
    if (signal?.aborted) return;
    const assistantId = crypto.randomUUID();
    await sink({ type: "message-start", message_id: assistantId });

    // ---- ④ 流式转发 token；usage 可能在 done 之前到达（状态更新），done 时刻定稿 model。----
    let text = "";
    let usage: TokenUsage | null = null;
    let model: string | null = null;
    let sawDone = false;
    try {
      for await (const event of deps.provider.chatStream(context.messages, { signal })) {
        if (event.type === "token") {
          text += event.delta;
          await sink({ type: "token", delta: event.delta });
        } else {
          if (event.usage) usage = event.usage;
          if (event.model) model = event.model;
          sawDone = true;
        }
      }
    } catch (err) {
      // 中止（LLM_ABORTED）或上游异常：不发 complete、不写 assistant，收束为稳定码 error。
      await sink({ type: "error", code: errorCodeOf(err) });
      return;
    }
    if (!sawDone || signal?.aborted) {
      await sink({ type: "error", code: "LLM_STREAM_INVALID" });
      return;
    }

    // ---- ⑤ 引用白名单：未知 id / 近似标记残留即 CITATION_NOT_ALLOWED 整轮失败；
    // 通过后再验来源仍存在（快照悬空 → SOURCE_GONE），杜绝悬空引用入库。----
    let content: string;
    let citations: Citation[];
    try {
      ({ content, citations } = parseCitationMarkers(text, context.sources));
      if (citations.length > 0 && !(await citedChunksStillExist(db, memberId, userId, citations))) {
        throw new Error("SOURCE_GONE");
      }
    } catch (err) {
      await sink({ type: "error", code: errorCodeOf(err) });
      return;
    }

    // ---- ⑥ finalize：UPDATE-first 再当一次删除哨兵（0 行 ⇒ CONVERSATION_GONE 不重建）；
    // 命中后才 INSERT assistant 行并按序发 citation / message-complete。----
    try {
      const finalize = await db
        .prepare("UPDATE conversations SET updated_at = ? WHERE id = ? AND member_id = ? AND user_id = ?")
        .bind(deps.clock(), conversationId, memberId, userId)
        .run();
      if (!finalize.meta.changes) {
        await sink({ type: "error", code: "CONVERSATION_GONE" });
        return;
      }

      const nowMs = deps.clock();
      const message: Message = {
        id: assistantId,
        conversation_id: conversationId,
        member_id: memberId,
        role: "assistant",
        content,
        citations,
        model,
        token_usage: usage,
        created_at: nowMs,
      };
      // 中止复查（用户裁定的产品语义）：流已完整结束（sawDone）的回答按「尽力而为持久化」处理——
      // 内容已生成，落库让用户刷新后仍能看到，对用户有利。但「流结束后的 aborted 检查」与这条
      // INSERT 之间仍是 TOCTOU 残窗，故在写入前再复查一次把窗口压到最小；任何非事务设计都无法
      // 把残窗归零（复查通过后、INSERT 落盘前的中止仍会持久化），残留部分即按上述语义接受。
      // 与其他中止路径一致：静默收束，不发 message-complete、不写 assistant。
      if (signal?.aborted) return;
      const insert = await db
        .prepare(
          `INSERT INTO messages
             (id, conversation_id, member_id, role, content, citations, model, token_usage, created_at)
           VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?)`,
        )
        .bind(
          assistantId,
          conversationId,
          memberId,
          content,
          JSON.stringify(citations),
          model,
          usage ? JSON.stringify(usage) : null,
          nowMs,
        )
        .run();
      if (!insert.meta.changes) {
        await sink({ type: "error", code: "CONVERSATION_GONE" });
        return;
      }

      for (const citation of citations) {
        await sink({ type: "citation", citation });
      }
      await sink({ type: "message-complete", message });
    } catch (err) {
      await sink({ type: "error", code: errorCodeOf(err) });
      return;
    }

    // ---- ⑦ 首轮自动标题。必须排在 message-complete **之后**：它是可用性增强，
    // 不能让一次额外的模型调用推迟用户看到回答，更不能因为它失败而毁掉一轮成功问答。
    // 但仍在 sink 关闭之前完成——前端在流读完后才失效会话列表，标题这时已经落库，
    // 那次重取就能直接拿到新标题，不需要为它新增 SSE 事件类型。
    // 整块 try/catch 静默：任何异常都只是保留默认标题。
    if (history.length === 0) {
      try {
        await autoTitleFirstTurn(
          deps,
          { memberId, userId, conversationId, memberName: retrieval.member.name },
          question,
          content,
        );
      } catch {
        /* 标题生成失败不影响本轮问答，保持默认标题 */
      }
    }
    return;
  } catch (err) {
    // 兜底：检索/prompt 组装阶段的意外异常也必须收敛成单条稳定码 error 事件。
    await sink({ type: "error", code: errorCodeOf(err) });
    return;
  }
}

// 静态子路径注册在文件内其他通配之前（conversations.ts 的 /:conversationId 是同前缀下的
// 二段通配，互不遮蔽仍保持同一注册纪律）。守卫链：requireAuth（挂载前缀已覆盖）→
// requireMemberAccess → requireConversationAccess，随后才进入流式编排。
chat.post("/:conversationId/messages", requireMemberAccess, requireConversationAccess, async (c) => {
  // 限流：放在守卫之后（已验证归属）但在 body 校验/检索/模型调用之前——
  // 被限流的请求不做任何费事的解析与模型调用（烧额度的主入口）。
  const limited = await enforceRateLimit(c, "message");
  if (limited) return limited;

  // 只校验 { content }；body 缺失/畸形与非对象 payload 同样落入 VALIDATION。
  // sendMessageSchema 默认 strip 未知键：body/query 里的 member_id 等伪造字段天然无效。
  const parsed = sendMessageSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);

  const deps = c.env.CHAT_ROUTE_DEPS ?? createChatRouteDeps(c.env);

  // 中止传播：客户端断开触发 raw.signal → 联动 controller → chatStream 协作式中止。
  const upstreamSignal = c.req.raw.signal;
  const abortController = new AbortController();
  const forwardAbort = () => abortController.abort();
  upstreamSignal?.addEventListener("abort", forwardAbort);

  return streamSSE(c, async (stream) => {
    let closed = false;
    // 死连接上的 writeSSE 会抛错：一律吞掉并停用 sink——后续事件静默丢弃即可。
    const sink: ChatTurnSink = async (event) => {
      if (closed || abortController.signal.aborted) {
        closed = true;
        return;
      }
      try {
        await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
      } catch {
        closed = true;
      }
    };

    try {
      await runChatTurn(
        deps,
        {
          memberId: c.get("memberId"),
          userId: c.get("userId"),
          conversationId: c.get("conversationId"),
          question: parsed.data.content,
          signal: abortController.signal,
        },
        sink,
      );
    } catch {
      // 编排层承诺不外抛；此处仅防御意外逃逸的同步异常，收敛为一条 LLM_INTERNAL。
      closed = true;
      try {
        await stream.writeSSE({
          event: "error",
          data: JSON.stringify({ type: "error", code: "LLM_INTERNAL" } satisfies ChatStreamEvent),
        });
      } catch {
        // 连接已死，尽人事
      }
    } finally {
      upstreamSignal?.removeEventListener("abort", forwardAbort);
    }
  });
});
