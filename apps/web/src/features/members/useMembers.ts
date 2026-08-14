import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type { MemberSummary, MemberDetail, CreateMemberInput, UpdateMemberInput } from "@medory/shared";
import { api } from "@/lib/api";

export function useMembers() {
  return useQuery<MemberSummary[]>({
    queryKey: ["members"],
    queryFn: () => api.get<MemberSummary[]>("/api/members"),
  });
}

export function useCreateMember() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateMemberInput) => api.post<MemberSummary>("/api/members", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["members"] }),
  });
}

export function useUpdateMember() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ memberId, input }: { memberId: string; input: UpdateMemberInput }) =>
      api.patch<MemberDetail>(`/api/members/${memberId}`, input),
    onSuccess: (_data, { memberId }) => {
      qc.invalidateQueries({ queryKey: ["members"] });
      qc.invalidateQueries({ queryKey: ["member", memberId] });
    },
  });
}

export function removeDeletedMemberQuery(qc: QueryClient, memberId: string) {
  qc.removeQueries({ queryKey: ["member", memberId], exact: true });
}

export function useDeleteMember() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (memberId: string) => api.del(`/api/members/${memberId}`),
    onSuccess: (_data, memberId) => {
      removeDeletedMemberQuery(qc, memberId);
      qc.invalidateQueries({ queryKey: ["members"] });
    },
  });
}

export function useMember(memberId: string | undefined) {
  return useQuery<MemberDetail>({
    queryKey: ["member", memberId],
    queryFn: () => api.get<MemberDetail>(`/api/members/${memberId}`),
    enabled: !!memberId,
  });
}
