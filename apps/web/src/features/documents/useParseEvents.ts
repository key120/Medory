import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { DocumentSummary, ParseEventPayload } from "@medory/shared";
import { documentQueryKey, documentsQueryKey } from "./useDocuments";
import { isActiveParseStatus } from "./docLabels";

/**
 * 订阅当前成员的解析状态。documents 由调用方传入（useDocuments 的响应式 data），
 * 不用 queryClient.getQueryData —— 那不是 React 响应源，无法在最后一份文档转终态时
 * 触发依赖变化并断开连接。
 *
 * 生命周期：出现 pending/processing 即连接；全部进入终态即 close。服务端 5 分钟主动
 * 收流，此时若仍有 active 文档，EventSource 会自动重连继续跟进；若无则本 effect 早已
 * 断开，不会陷入无意义的重连循环。
 */
export function useParseEvents(memberId: string | undefined, documents: DocumentSummary[] | undefined): void {
  const qc = useQueryClient();
  const hasActive = documents?.some((doc) => isActiveParseStatus(doc.parse_status)) ?? false;

  useEffect(() => {
    if (!memberId || !hasActive) return;

    // 同域 httpOnly Cookie 自动随 EventSource 携带；withCredentials 显式表明意图。
    const source = new EventSource(`/api/members/${memberId}/documents/events`, { withCredentials: true });

    const onStatus = (event: Event) => {
      let payload: ParseEventPayload;
      try {
        payload = JSON.parse((event as MessageEvent<string>).data) as ParseEventPayload;
      } catch {
        return; // 畸形载荷直接忽略，绝不因此破坏既有缓存
      }

      // 只改当前成员列表里 id 匹配的那一行
      qc.setQueryData<DocumentSummary[]>(documentsQueryKey(memberId), (current) =>
        current?.map((doc) =>
          doc.id === payload.document_id
            ? {
                ...doc,
                parse_status: payload.parse_status,
                doc_type: payload.doc_type,
                summary: payload.summary,
                parse_error: payload.parse_error,
              }
            : doc
        )
      );
      // 详情含 content_md/facts（事件里没有），交给重取；exact 命中该文档详情，
      // 且仅当详情查询处于活跃（预览已打开）时才真正发请求，否则只标脏无网络开销。
      void qc.invalidateQueries({ queryKey: documentQueryKey(memberId, payload.document_id), exact: true });
      // 不失效成员列表：document_count 统计所有状态的文档行，解析状态变化不改变计数
      // （计数只随上传/删除变化，两条路径已各自失效 members）。连接瞬间 SSE 会把当前
      // 全部文档逐条回放为 document-status，若在此失效 members 会产生随文档数线性的
      // /api/members 突发（sidebar 的 members 查询是活跃的，每次失效都真的重取）。
    };

    source.addEventListener("document-status", onStatus);
    return () => {
      source.removeEventListener("document-status", onStatus);
      source.close();
    };
  }, [memberId, hasActive, qc]);
}
