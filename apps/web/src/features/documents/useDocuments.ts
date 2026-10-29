import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type MutationFunctionContext,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import type { DocumentDetail, DocumentSummary } from "@medory/shared";
import { api } from "@/lib/api";

// Query key 工厂：成员/文档维度隔离，禁止在别处手写字面量数组以免漂移。
export function documentsQueryKey(memberId: string | undefined) {
  return ["documents", memberId] as const;
}

export function documentQueryKey(memberId: string | undefined, docId: string | undefined) {
  return ["document", memberId, docId] as const;
}

export function useDocuments(memberId: string | undefined) {
  const pendingIds = new Set(usePendingBatchDeleteIds(memberId));
  return useQuery<DocumentSummary[]>({
    queryKey: documentsQueryKey(memberId),
    queryFn: () => api.get<DocumentSummary[]>(`/api/members/${memberId}/documents`),
    enabled: Boolean(memberId),
    // select 只遮罩视图，GET/SSE 写入的服务端列表仍保存在原有成员 Query 中。
    select: (documents) => documents.filter((document) => !pendingIds.has(document.id)),
  });
}

export function useDocument(memberId: string | undefined, docId: string | undefined) {
  return useQuery<DocumentDetail>({
    queryKey: documentQueryKey(memberId, docId),
    queryFn: () => api.get<DocumentDetail>(`/api/members/${memberId}/documents/${docId}`),
    enabled: Boolean(memberId && docId),
  });
}

/**
 * 变更后统一失效：当前成员的文档列表、受影响文档详情、以及成员列表
 * （成员卡片会展示资料计数/最近就诊）。只失效目标成员，绝不波及其他成员的列表。
 */
export function invalidateDocumentQueries(
  qc: QueryClient,
  memberId: string,
  docId?: string
): Promise<void> {
  const tasks = [
    qc.invalidateQueries({ queryKey: documentsQueryKey(memberId), exact: true }),
    qc.invalidateQueries({ queryKey: ["members"] }),
  ];
  if (docId) {
    tasks.push(qc.invalidateQueries({ queryKey: documentQueryKey(memberId, docId), exact: true }));
  }
  return Promise.all(tasks).then(() => undefined);
}

export function removeDeletedDocumentQuery(qc: QueryClient, memberId: string, docId: string) {
  qc.removeQueries({ queryKey: documentQueryKey(memberId, docId), exact: true });
}

export function useDeleteDocument(memberId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (docId: string) => api.del(`/api/members/${memberId}/documents/${docId}`),
    onSuccess: async (_data, docId) => {
      if (!memberId) return;
      // 详情整行移除（文档已不存在），列表与成员列表失效重取
      removeDeletedDocumentQuery(qc, memberId, docId);
      await invalidateDocumentQueries(qc, memberId);
    },
  });
}

export type BatchDeleteResult = { succeeded: string[]; failed: string[] };

export function batchDeleteMutationKey(memberId: string | undefined) {
  return ["batch-delete-documents", memberId] as const;
}

type BatchDeleteContext = {
  memberId: string;
  listQuery: Query | undefined;
  previousList: DocumentSummary[] | undefined;
};

function batchDeleteMemberId(context: MutationFunctionContext): string {
  const memberId = context.mutationKey?.[1];
  if (typeof memberId !== "string" || !memberId) throw new Error("MEMBER_REQUIRED");
  return memberId;
}

export function usePendingBatchDeleteIds(memberId: string | undefined): string[] {
  const qc = useQueryClient();
  const filters = {
    mutationKey: batchDeleteMutationKey(memberId),
    exact: true,
    status: "pending" as const,
  };
  // 安装版 v5.101.4 仅在 cache 通知时重算 useMutationState 的 result；filters 的
  // rerender 本身不会重算。它负责订阅，render 再按当前成员读取，切页即刻隔离。
  useMutationState<string[]>({
    filters,
    select: (mutation) => (mutation.state.variables as string[] | undefined) ?? [],
  });
  const batches = qc.getMutationCache().findAll(filters);
  return [...new Set(batches.flatMap((mutation) => (mutation.state.variables as string[] | undefined) ?? []))];
}

/** 成员级批量删除：六份并发、批间顺序；pending 遮罩跨组件挂载共享。 */
export function useBatchDeleteDocuments(memberId: string | undefined) {
  const qc = useQueryClient();
  return useMutation<BatchDeleteResult, Error, string[], BatchDeleteContext>({
    mutationKey: batchDeleteMutationKey(memberId),
    retry: false,
    mutationFn: async (documentIds, mutationContext) => {
      const batchMemberId = batchDeleteMemberId(mutationContext);
      const ids = [...new Set(documentIds)];
      const result: BatchDeleteResult = { succeeded: [], failed: [] };
      for (let offset = 0; offset < ids.length; offset += 6) {
        const batch = ids.slice(offset, offset + 6);
        const outcomes = await Promise.allSettled(batch.map(async (id) => {
          await api.del(`/api/members/${batchMemberId}/documents/${id}`);
        }));
        outcomes.forEach((outcome, index) => {
          result[outcome.status === "fulfilled" ? "succeeded" : "failed"].push(batch[index]);
        });
      }
      return result;
    },
    onMutate: async (documentIds, mutationContext) => {
      // callback context 的 key 固定在 execute 开始时，不随组件 rerender 改变。
      const batchMemberId = batchDeleteMemberId(mutationContext);
      if (documentIds.length === 0) return { memberId: batchMemberId, listQuery: undefined, previousList: undefined };
      const listKey = documentsQueryKey(batchMemberId);
      await qc.cancelQueries({ queryKey: listKey, exact: true });
      const listQuery = qc.getQueryCache().find({ queryKey: listKey, exact: true });
      const previousList = qc.getQueryData<DocumentSummary[]>(listKey);
      const ids = new Set(documentIds);
      qc.setQueryData<DocumentSummary[]>(listKey, (current) => current?.filter((row) => !ids.has(row.id)));
      return { memberId: batchMemberId, listQuery, previousList };
    },
    onSettled: async (data, _error, documentIds, context) => {
      if (!context || documentIds.length === 0) return;
      const { memberId: batchMemberId, listQuery, previousList } = context;
      const listKey = documentsQueryKey(batchMemberId);
      const sameQuery = () => qc.getQueryCache().find({ queryKey: listKey, exact: true }) === listQuery;
      // 认证清理销毁了旧 Query；同 key 的新对象也不是这一批的缓存，不能回填或结算它。
      if (listQuery && !sameQuery()) return;
      // 先 cancel：取消会恢复 GET 开始时的缓存，放在合并之后会复活已删除的旧行。
      await qc.cancelQueries({ queryKey: listKey, exact: true });
      if (listQuery && !sameQuery()) return;
      const outcome = data ?? { succeeded: [], failed: [...new Set(documentIds)] };
      for (const id of outcome.succeeded) removeDeletedDocumentQuery(qc, batchMemberId, id);
      // 同成员的其他批次可能已成功删除同一 id（如预览弹窗单删与批量删并发）。
      // execute() 在 onSettled 之后才 dispatch success，故本批次此刻仍是 pending，
      // 只有「其他已成功批次」会落进 deletedElsewhere——旧批次的失败快照不得复活它们。
      const deletedElsewhere = new Set<string>();
      for (const mutation of qc.getMutationCache().findAll({
        mutationKey: batchDeleteMutationKey(batchMemberId),
        exact: true,
        status: "success",
      })) {
        const succeeded = (mutation.state.data as BatchDeleteResult | undefined)?.succeeded ?? [];
        for (const id of succeeded) deletedElsewhere.add(id);
      }
      if (listQuery && sameQuery()) {
        const succeeded = new Set(outcome.succeeded);
        const failed = new Set(outcome.failed);
        qc.setQueryData<DocumentSummary[]>(listKey, (current) => {
          if (!current) return current;
          const merged = current.filter((row) => !succeeded.has(row.id) && !deletedElsewhere.has(row.id));
          const existing = new Set(merged.map((row) => row.id));
          for (const row of previousList ?? []) {
            if (failed.has(row.id) && !existing.has(row.id) && !deletedElsewhere.has(row.id)) {
              merged.push(row);
              existing.add(row.id);
            }
          }
          return merged;
        });
      }
      // pending 保留到服务端真值重取结束；重取失败不是 DELETE 失败，更不能重放 DELETE。
      await invalidateDocumentQueries(qc, batchMemberId).catch(() => undefined);
    },
  });
}

export function useReparseDocument(memberId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (docId: string) => api.post(`/api/members/${memberId}/documents/${docId}/reparse`),
    onSuccess: async (_data, docId) => {
      if (!memberId) return;
      await invalidateDocumentQueries(qc, memberId, docId);
    },
  });
}

/** `useUpdateDocument` 乐观更新的回滚快照。 */
type UpdateContext = {
  listKey: ReturnType<typeof documentsQueryKey>;
  detailKey: ReturnType<typeof documentQueryKey>;
  prevList: DocumentSummary[] | undefined;
  prevDetail: DocumentDetail | undefined;
};

/**
 * 更新文档元数据（手动修正 doc_date 和 institution）
 *
 * **乐观更新**：`onMutate` 里就把两处缓存的字段换掉，所以弹窗在回车那一刻即刻
 * 显示新值。失败时 `onError` 按快照回滚——否则界面会留着一个服务端并不存在的值。
 *
 * 先 `cancelQueries` 再写缓存：一个在途的 GET 会带着旧值返回并盖掉乐观值。
 */
export function useUpdateDocument(memberId: string | undefined) {
  const qc = useQueryClient();
  return useMutation<
    { ok: true },
    Error,
    { docId: string; input: { doc_date?: string | null; institution?: string | null } },
    UpdateContext
  >({
    mutationFn: async ({ docId, input }) => {
      return api.patch(`/api/members/${memberId}/documents/${docId}`, input);
    },
    onMutate: async ({ docId, input }) => {
      const listKey = documentsQueryKey(memberId);
      const detailKey = documentQueryKey(memberId, docId);
      await qc.cancelQueries({ queryKey: listKey, exact: true });
      await qc.cancelQueries({ queryKey: detailKey, exact: true });
      const prevList = qc.getQueryData<DocumentSummary[]>(listKey);
      const prevDetail = qc.getQueryData<DocumentDetail>(detailKey);
      qc.setQueryData<DocumentSummary[]>(listKey, (current) =>
        current?.map((item) => (item.id === docId ? { ...item, ...input } : item))
      );
      qc.setQueryData<DocumentDetail>(detailKey, (current) =>
        current ? { ...current, ...input } : current
      );
      return { listKey, detailKey, prevList, prevDetail };
    },
    onError: (_error, _variables, context) => {
      if (!context) return;
      if (context.prevList) qc.setQueryData(context.listKey, context.prevList);
      if (context.prevDetail) qc.setQueryData(context.detailKey, context.prevDetail);
    },
    // 成功与失败都回到服务端真值：成功时重取的值与乐观值一致，界面不会闪
    onSettled: (_data, _error, { docId }) => {
      if (!memberId) return;
      void invalidateDocumentQueries(qc, memberId, docId);
    },
  });
}

/**
 * 批量下载选中文档：POST 文档 id 列表，服务端打包回 zip，浏览器侧经临时
 * object URL 触发保存为「健康资料.zip」，随即释放 URL。纯副作用、不改任何缓存。
 */
export function useBatchDownloadDocuments(memberId: string | undefined) {
  return useMutation({
    mutationFn: async (documentIds: string[]) => {
      const blob = await api.postForBlob(`/api/members/${memberId}/documents/download`, {
        document_ids: documentIds,
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "健康资料.zip";
      anchor.click();
      URL.revokeObjectURL(url);
    },
  });
}
