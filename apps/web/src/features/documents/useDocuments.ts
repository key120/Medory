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

/**
 * 更新文档元数据（手动修正 doc_date 和 institution）
 */
export function useUpdateDocument(memberId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      docId,
      input,
    }: {
      docId: string;
      input: { doc_date?: string | null; institution?: string | null };
    }) => {
      return api.patch(`/api/members/${memberId}/documents/${docId}`, input);
    },
    onSuccess: async (_data, { docId }) => {
      if (!memberId) return;
      await invalidateDocumentQueries(qc, memberId, docId);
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
