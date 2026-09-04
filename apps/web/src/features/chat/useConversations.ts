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

/** `useRenameConversation` 乐观更新的回滚快照。 */
type RenameContext = {
  listKey: ReturnType<typeof conversationsQueryKey>;
  detailKey: ReturnType<typeof conversationQueryKey>;
  prevList: ConversationSummary[] | undefined;
  prevDetail: ConversationDetail | undefined;
};

/**
 * 重命名会话。只碰会话列表与该会话详情——`conversation_count` 没变，所以不碰
 * `["members"]`（多失效一次会让整个成员列表重取，纯浪费）。
 *
 * **乐观更新**：`onMutate` 里就把两处缓存的 title 换掉，所以侧栏在回车那一刻即刻
 * 显示新名字。此前只在 `onSuccess` 里失效，用户要等「PATCH 往返 + 列表重取」两趟
 * 网络才看到改动（实测约 1 秒的可感延迟，像是没生效）。失败时 `onError` 按快照
 * 回滚——否则界面会留着一个服务端并不存在的名字，直到下一次重取才纠正。
 *
 * 先 `cancelQueries` 再写缓存：一个在途的列表 GET 会带着旧标题返回并盖掉乐观值。
 *
 * 服务端刻意不刷新 `updated_at`（列表按「最后活跃时间」倒序），所以改名不会让
 * 陈旧会话跳到今天活跃会话之前——前端也不要自己重排。
 */
export function useRenameConversation(memberId: string | undefined) {
  const qc = useQueryClient();
  return useMutation<ConversationSummary, Error, { conversationId: string; title: string }, RenameContext>({
    mutationFn: ({ conversationId, title }) =>
      api.patch<ConversationSummary>(
        `/api/members/${memberId}/conversations/${conversationId}`,
        { title }
      ),
    onMutate: async ({ conversationId, title }) => {
      const listKey = conversationsQueryKey(memberId);
      const detailKey = conversationQueryKey(memberId, conversationId);
      await qc.cancelQueries({ queryKey: listKey, exact: true });
      const prevList = qc.getQueryData<ConversationSummary[]>(listKey);
      const prevDetail = qc.getQueryData<ConversationDetail>(detailKey);
      qc.setQueryData<ConversationSummary[]>(listKey, (current) =>
        current?.map((item) => (item.id === conversationId ? { ...item, title } : item))
      );
      qc.setQueryData<ConversationDetail>(detailKey, (current) =>
        current ? { ...current, title } : current
      );
      return { listKey, detailKey, prevList, prevDetail };
    },
    onError: (_error, _variables, context) => {
      if (!context) return;
      if (context.prevList) qc.setQueryData(context.listKey, context.prevList);
      if (context.prevDetail) qc.setQueryData(context.detailKey, context.prevDetail);
    },
    // 成功与失败都回到服务端真值：成功时重取的标题与乐观值一致，界面不会闪
    onSettled: (_data, _error, { conversationId }) => {
      if (!memberId) return;
      void qc.invalidateQueries({ queryKey: conversationsQueryKey(memberId), exact: true });
      void qc.invalidateQueries({
        queryKey: conversationQueryKey(memberId, conversationId),
        exact: true,
      });
    },
  });
}

/**
 * 删除会话。除会话列表外**必须**失效 `["members"]`：`conversation_count` 归 0 时
 * `MemberRow` 的 `hasConversations` 转 false，整个会话区（以及会话列表 query 的
 * `enabled`）要跟着收起；漏失效会留下一串指向已删会话的死链接。这与
 * `useCreateConversation` 为「第一个会话」失效 `["members"]` 是同一枚硬币的两面。
 *
 * 该会话的详情缓存直接 remove 而非 invalidate：行已经不存在，重取只会拿到 404。
 */
export function useDeleteConversation(memberId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (conversationId: string) =>
      api.del<{ ok: true }>(`/api/members/${memberId}/conversations/${conversationId}`),
    onSuccess: (_data, conversationId) => {
      if (!memberId) return;
      qc.removeQueries({ queryKey: conversationQueryKey(memberId, conversationId), exact: true });
      void qc.invalidateQueries({ queryKey: conversationsQueryKey(memberId), exact: true });
      void qc.invalidateQueries({ queryKey: ["members"] });
    },
  });
}
