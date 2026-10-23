import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { MeResponse, LoginInput, RegisterInput } from "@medory/shared";
import { api, ApiError } from "@/lib/api";

export function useMe() {
  return useQuery<MeResponse | null>({
    queryKey: ["me"],
    queryFn: async () => {
      try {
        return await api.get<MeResponse>("/api/auth/me");
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null; // 未登录不是错误
        throw e;
      }
    },
    retry: false,
    staleTime: 60_000,
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: LoginInput) => api.post<MeResponse>("/api/auth/login", input),
    onSuccess: (me) => {
      // 登录即身份切换的安全边界：会话可能从 A（过期/他页登出）直接换到 B，绝不能让
      // B 看到 A 的健康数据缓存。七族 removeQueries 会销毁并取消旧查询——晚到的 A
      // 响应不能重新填回缓存；me 直接写登录响应的真值，RequireAuthRoute 不空转一拍。
      clearAuthenticatedQueries(qc);
      qc.setQueryData(["me"], me);
    },
  });
}

export function useRegister() {
  const qc = useQueryClient();
  // 注册不自动建会话；成功后前端立即用同凭据登录（见 RegisterPage）
  return useMutation({
    mutationFn: (input: RegisterInput) => api.post<MeResponse>("/api/auth/register", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
}

/**
 * 登出/账号切换时清空一切随认证身份而来的缓存。documents/document、members/member、
 * conversations/conversation 与 search 同属一个安全边界：漏掉任一类都可能让下一个
 * 登录用户短暂看到上一个账号的数据（搜索结果聚合成员名/会话标题/文件名，同样随账号而来）。
 */
export function clearAuthenticatedQueries(qc: QueryClient) {
  qc.removeQueries({ queryKey: ["members"] });
  qc.removeQueries({ queryKey: ["member"] });
  qc.removeQueries({ queryKey: ["documents"] });
  qc.removeQueries({ queryKey: ["document"] });
  qc.removeQueries({ queryKey: ["conversations"] });
  qc.removeQueries({ queryKey: ["conversation"] });
  qc.removeQueries({ queryKey: ["search"] });
  qc.setQueryData(["me"], null);
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post("/api/auth/logout"),
    onSuccess: () => clearAuthenticatedQueries(qc),
  });
}
