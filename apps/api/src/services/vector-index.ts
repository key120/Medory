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

/**
 * 查询命中随带的 metadata：属**不可信边界**——索引侧可能返回缺字段、空串或指向别的成员的
 * metadata（changeset 异步、历史脏向量、人为投毒）。故用 Partial 描述，检索层必须先做运行时
 * 归属断言（member_id 相等 + document_id 非空）才可当 StoredVectorMetadata 消费。
 * 写入侧（upsert）仍要求完整的 StoredVectorMetadata，不得借此弱化写入契约。
 */
export type QueriedVectorMetadata = Partial<StoredVectorMetadata>;

export interface VectorIndex {
  upsert(vectors: StoredVector[]): Promise<{ mutationId: string }>;
  deleteByIds(ids: string[]): Promise<{ mutationId: string }>;
  query(
    vector: number[],
    options: { topK?: number; filter?: { member_id?: string }; returnMetadata?: boolean | "all" | "indexed" },
  ): Promise<{ matches: Array<{ id: string; score: number; metadata: QueriedVectorMetadata }>; count: number }>;
}
