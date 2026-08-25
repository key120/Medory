// Vectorize 的生产最小接口（规格：检索与删除的单一收敛点）。
// 业务层（Task 9 的 indexer / retrieval / finalizeDeletion）只依赖此接口，
// 便于单测注入 fake 并强制 member_id metadata filter；生产模块不得 import 测试代码。

/** 每条向量随存的隔离元数据：member_id 是检索过滤与越界断言的第一性字段。 */
export interface StoredVectorMetadata {
  member_id: string;
  document_id: string;
  doc_date: string;
}

/** 一条向量：id 同时是 D1 chunks 行的主键（确定性 `${documentId}:${seq}`）。 */
export interface StoredVector {
  id: string;
  values: number[];
  metadata: StoredVectorMetadata;
}

export interface VectorIndex {
  upsert(vectors: StoredVector[]): Promise<{ mutationId: string }>;
  deleteByIds(ids: string[]): Promise<{ mutationId: string }>;
  query(
    vector: number[],
    options: { topK?: number; filter?: { member_id?: string }; returnMetadata?: boolean | "all" | "indexed" },
  ): Promise<{ matches: Array<{ id: string; score: number; metadata: StoredVectorMetadata }>; count: number }>;
}
