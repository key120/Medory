import type { QueriedVectorMetadata, StoredVector, VectorIndex } from "../src/services/vector-index";
import type { ChatOptions, ChatStreamOptions, LLMMessage, LLMProvider, LLMStreamEvent, VisionInput } from "../src/services/llm/types";

/** 可注入的一条 query 命中。metadata 走不可信边界类型，允许缺字段或指向别的成员。 */
export type FakeQueryMatch = { id: string; score: number; metadata: QueriedVectorMetadata };

export interface FakeVectorIndex extends VectorIndex {
  /** 已写入的向量，测试可直接读它断言 upsert/deleteByIds 的效果。 */
  vectors: Map<string, StoredVector>;
  /**
   * 注入的命中队列：非 null 时 query 原样返回它（含违反成员边界的 metadata），
   * 用于驱动检索层的越界断言用例；为 null 时走下面基于 `vectors` 的默认行为。
   */
  queryMatches: FakeQueryMatch[] | null;
}

// 内存版 Vectorize fake：deleteByIds/upsert 直接读写 Map，query 强制 member_id filter。
// query 缺少 member_id 时抛 MEMBER_FILTER_REQUIRED —— 检索隔离的守卫（红线12 与检索用例都靠它）。
// 默认 query 按 metadata.member_id 过滤，并给出**确定性递减分数**（1、0.99、0.98…），
// 使排序断言稳定；需要精确控制命中或注入恶意 metadata 时改用 `queryMatches`。
export function createFakeVectorIndex(): FakeVectorIndex {
  const vectors = new Map<string, StoredVector>();
  const fake: FakeVectorIndex = {
    vectors,
    queryMatches: null,
    async upsert(items) {
      for (const item of items) vectors.set(item.id, structuredClone(item));
      return { mutationId: crypto.randomUUID() };
    },
    async deleteByIds(ids) {
      for (const id of ids) vectors.delete(id);
      return { mutationId: crypto.randomUUID() };
    },
    async query(_vector, options) {
      // filter 校验必须在注入分支**之前**：否则「移除 filter.member_id」的变异会被注入路径掩盖。
      if (!options.filter?.member_id) throw new Error("MEMBER_FILTER_REQUIRED");
      if (fake.queryMatches) {
        const injected = structuredClone(fake.queryMatches);
        return { matches: injected, count: injected.length };
      }
      const filtered = [...vectors.values()]
        .filter((item) => item.metadata.member_id === options.filter?.member_id)
        .slice(0, options.topK ?? 5)
        .map((item, index) => ({ id: item.id, score: (100 - index) / 100, metadata: item.metadata }));
      return { matches: filtered, count: filtered.length };
    },
  };
  return fake;
}

// 离线 LLM fake：记录每次调用，按测试注入 chat/vision 的输出或错误（Error 即抛出，
// 用于驱动重试用例）；未注入时返回稳定的默认产物。embed 返回与输入等长、维度可调的
// 确定性向量，供索引/检索用例断言，绝不调真实模型。
export class FakeLLMProvider implements LLMProvider {
  chatCalls: Array<{ messages: LLMMessage[]; options?: ChatOptions }> = [];
  visionCalls: VisionInput[] = [];
  embedCalls: string[][] = [];
  chatResults: Array<string | Error> = [];
  visionResults: Array<string | Error> = [];
  embeddingDimension = 4;

  async chat(messages: LLMMessage[], options?: ChatOptions): Promise<string> {
    this.chatCalls.push({ messages, options });
    const result = this.chatResults.shift() ?? JSON.stringify({ payload: {}, facts: [] });
    if (result instanceof Error) throw result;
    return result;
  }

  async vision(input: VisionInput): Promise<string> {
    this.visionCalls.push(input);
    const result = this.visionResults.shift() ?? JSON.stringify({ doc_type: "other", content_md: "# 报告" });
    if (result instanceof Error) throw result;
    return result;
  }

  async embed(texts: string[]): Promise<number[][]> {
    this.embedCalls.push(texts);
    return texts.map((_text, index) => Array.from({ length: this.embeddingDimension }, (_v, dim) => index + dim));
  }

  // ---- chatStream（M3）：与 chat 平行的逐调用脚本注入，互不影响现有 chatResults 语义。----

  chatStreamCalls: Array<{ messages: LLMMessage[]; options?: ChatStreamOptions }> = [];
  /**
   * 逐调用脚本队列：每个数组是一次 chatStream 调用按序产出的事件序列；
   * Error 元素表示推进到该步时直接抛出（驱动消费侧错误路径）。usage/model
   * 注入通过在脚本里放对应的 done 事件完成，fake 原样透传不做加工。
   */
  chatStreamResults: Array<Array<LLMStreamEvent | Error>> = [];
  /** 相邻事件间的人为延迟(ms)，用于消费侧取消（signal.aborted → LLM_ABORTED）用例；0 = 不延迟。 */
  chatStreamDelayMs = 0;

  async *chatStream(messages: LLMMessage[], options?: ChatStreamOptions): AsyncIterable<LLMStreamEvent> {
    this.chatStreamCalls.push({ messages, options });
    const script: Array<LLMStreamEvent | Error> =
      this.chatStreamResults.length > 0
        ? this.chatStreamResults.shift()!
        : [{ type: "done", model: options?.model ?? "fake-chat" }];
    for (const step of script) {
      if (this.chatStreamDelayMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, this.chatStreamDelayMs));
      // 取消优先于注入错误是**有意**的优先级：真实 provider 里客户端断开同样先于上游异常被观测到
      // （中止一旦发生，脚本后续那一步根本不会被请求）。因此「中途中止 + 注入 Error」的用例
      // 得到的是 LLM_ABORTED 而非注入的错误码——想断言注入错误就别在同一步之前中止。
      if (options?.signal?.aborted) throw new Error("LLM_ABORTED");
      if (step instanceof Error) throw step;
      yield step;
    }
  }
}
