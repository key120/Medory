import { useQuery } from "@tanstack/react-query";
import type { ConversationDetail, ConversationSummary } from "@medory/shared";
import { api } from "@/lib/api";

// Query key 工厂：成员/会话维度隔离，与 useDocuments / useMembers 同一模式，
// 禁止在别处手写字面量数组以免漂移。id 缺失时以 undefined 占位，由 enabled 跳过。
export const conversationsQueryKey = (memberId?: string) => ["conversations", memberId] as const;

export const conversationQueryKey = (memberId?: string, conversationId?: string) =>
  ["conversation", memberId, conversationId] as const;

export function useConversations(memberId: string | undefined) {
  return useQuery<ConversationSummary[]>({
    queryKey: conversationsQueryKey(memberId),
    queryFn: () => api.get<ConversationSummary[]>(`/api/members/${memberId}/conversations`),
    enabled: Boolean(memberId),
  });
}

export function useConversation(memberId: string | undefined, conversationId: string | undefined) {
  return useQuery<ConversationDetail>({
    queryKey: conversationQueryKey(memberId, conversationId),
    queryFn: () => api.get<ConversationDetail>(`/api/members/${memberId}/conversations/${conversationId}`),
    enabled: Boolean(memberId && conversationId),
  });
}
