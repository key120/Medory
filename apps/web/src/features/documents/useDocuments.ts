import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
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
  return useQuery<DocumentSummary[]>({
    queryKey: documentsQueryKey(memberId),
    queryFn: () => api.get<DocumentSummary[]>(`/api/members/${memberId}/documents`),
    enabled: Boolean(memberId),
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
