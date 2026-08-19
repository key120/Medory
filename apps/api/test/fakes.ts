import type { StoredVector, VectorIndex } from "../src/services/vector-index";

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
