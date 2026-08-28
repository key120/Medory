import { useQuery } from "@tanstack/react-query";
import type { SearchResults } from "@medory/shared";
import { api } from "@/lib/api";

// Query key 工厂：以 q 为唯一维度，禁止在别处手写字面量数组以免漂移。
// 搜索结果含用户敏感元数据（成员名/会话标题/文件名），该 key 族必须保持
// 登记在 useAuth.ts 的 clearAuthenticatedQueries 里（登出清理安全边界）。
export function searchQueryKey(q: string) {
  return ["search", q] as const;
}

export function useSearch(q: string | null) {
  return useQuery<SearchResults>({
    queryKey: searchQueryKey(q ?? ""),
    queryFn: () => api.get<SearchResults>(`/api/search?q=${encodeURIComponent(q ?? "")}`),
    // null = 输入为空/未防抖到位，不发请求（空态提示由 SearchPopover 呈现）
    enabled: Boolean(q),
  });
}
