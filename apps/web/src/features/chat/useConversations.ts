import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConversationDetail, ConversationSummary } from "@medory/shared";
import { api } from "@/lib/api";

// Query key 工厂：成员/会话维度隔离，与 useDocuments / useMembers 同一模式，
// 禁止在别处手写字面量数组以免漂移。id 缺失时以 undefined 占位，由 enabled 跳过。
export const conversationsQueryKey = (memberId?: string) => ["conversations", memberId] as const;

export const conversationQueryKey = (memberId?: string, conversationId?: string) =>
  ["conversation", memberId, conversationId] as const;

export function useConversations(
  memberId: string | undefined,
  options?: { enabled?: boolean }
) {
  return useQuery<ConversationSummary[]>({
    queryKey: conversationsQueryKey(memberId),
    queryFn: () => api.get<ConversationSummary[]>(`/api/members/${memberId}/conversations`),
    // 默认行为不变；成员树的二级目录用 options.enabled 把请求收紧到「节点可见」，
    // 否则侧栏每个成员行都会无条件拉一遍会话列表（N+1）。
    enabled: options?.enabled ?? Boolean(memberId),
  });
}

export function useConversation(memberId: string | undefined, conversationId: string | undefined) {
  return useQuery<ConversationDetail>({
    queryKey: conversationQueryKey(memberId, conversationId),
    queryFn: () => api.get<ConversationDetail>(`/api/members/${memberId}/conversations/${conversationId}`),
    enabled: Boolean(memberId && conversationId),
  });
}

/**
 * 新建会话（不带标题 = 服务端生成默认标题）。路由跳转由调用方负责——
 * hook 只保证列表缓存正确：失效当前成员的会话列表（exact: true，绝不波及
 * 其他成员）**以及成员列表**。路径里的 memberId 只能来自调用方的 URL 参数。
 *
 * `["members"]` 这一族必须一起失效：`MemberSummary.conversation_count` 不只是
 * 展示计数，它同时是侧栏会话目录的门禁（`MemberRow` 靠它 > 0 才渲染目录节点、
 * 才把会话列表 query 的 `enabled` 打开，`CollapsedMemberMenu` 复用同一行）。
 * 少了它，成员的**第一个**会话建完后那次失效是打在一个 disabled query 上、
 * 完全无效，会话在侧栏永久不可见。与 `useDocuments.ts` 的
 * `invalidateDocumentQueries` 为 `document_count` 失效 `["members"]` 同因。
 */
export function useCreateConversation(memberId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<ConversationSummary>(`/api/members/${memberId}/conversations`, {}),
    onSuccess: () => {
      if (!memberId) return;
      void qc.invalidateQueries({ queryKey: conversationsQueryKey(memberId), exact: true });
      void qc.invalidateQueries({ queryKey: ["members"] });
    },
  });
}
