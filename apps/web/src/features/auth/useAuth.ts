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
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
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

export function clearAuthenticatedQueries(qc: QueryClient) {
  qc.removeQueries({ queryKey: ["members"] });
  qc.removeQueries({ queryKey: ["member"] });
  qc.setQueryData(["me"], null);
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post("/api/auth/logout"),
    onSuccess: () => clearAuthenticatedQueries(qc),
  });
}
