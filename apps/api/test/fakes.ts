import type { StoredVector, VectorIndex } from "../src/services/vector-index";
import type { ChatOptions, LLMMessage, LLMProvider, VisionInput } from "../src/services/llm/types";

// 内存版 Vectorize fake：deleteByIds/upsert 直接读写 Map，query 强制 member_id filter。
// query 缺少 member_id 时抛 MEMBER_FILTER_REQUIRED —— 检索隔离的守卫，供 Task 9 的检索用例复用；
// 红线8 只用到 upsert/deleteByIds，query 的 filter 强制留待 Task 9。测试可直接读 `.vectors` 断言。
export function createFakeVectorIndex(): VectorIndex & { vectors: Map<string, StoredVector> } {
  const vectors = new Map<string, StoredVector>();
  return {
    vectors,
    async upsert(items) {
      for (const item of items) vectors.set(item.id, structuredClone(item));
      return { mutationId: crypto.randomUUID() };
    },
    async deleteByIds(ids) {
      for (const id of ids) vectors.delete(id);
      return { mutationId: crypto.randomUUID() };
    },
    async query(_vector, options) {
      if (!options.filter?.member_id) throw new Error("MEMBER_FILTER_REQUIRED");
      const filtered = [...vectors.values()]
        .filter((item) => item.metadata.member_id === options.filter?.member_id)
        .slice(0, options.topK ?? 5)
        .map((item) => ({ id: item.id, score: 1, metadata: item.metadata }));
      return { matches: filtered, count: filtered.length };
    },
  };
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
}
