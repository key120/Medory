import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DocumentSummary, ParseStatus } from "@medory/shared";
import { UploadProvider, useUpload } from "./UploadProvider";

// 队列被编排，uploadFile mock 掉；useDocuments mock 掉以受控喂 parse_status。
const uploadFileMock = vi.hoisted(() => vi.fn());
vi.mock("./uploadFile", () => ({ uploadFile: uploadFileMock }));
const useDocumentsMock = vi.hoisted(() => vi.fn());
vi.mock("./useDocuments", async (orig) => ({
  ...(await orig<typeof import("./useDocuments")>()),
  useDocuments: useDocumentsMock,
}));

function docs(status: ParseStatus): { data: DocumentSummary[] } {
  return {
    data: [
      {
        id: "doc-a",
        member_id: "member-1",
        file_name: "a.jpg",
        mime_type: "image/jpeg",
        doc_type: null,
        doc_date: null,
        institution: null,
        summary: null,
        parse_status: status,
        parse_error: null,
        created_at: 1,
      } as unknown as DocumentSummary,
    ],
  };
}

function Consumer() {
  const { openUploadDialog, enqueue } = useUpload();
  return (
    <div>
      <button onClick={() => openUploadDialog()}>open</button>
      <button onClick={() => enqueue([new File(["x"], "a.jpg", { type: "image/jpeg" })])}>add</button>
    </div>
  );
}

function renderProvider() {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <UploadProvider memberId="member-1">
        <Consumer />
      </UploadProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  uploadFileMock.mockReset();
  // 模拟"上传完成、已提交解析队列"：把阶段推进到 queued（真实 uploadFile 结尾就是它），
  // 此后行的去留/文案由文档解析状态接管。裸 mockResolvedValue 会让阶段停在 preparing、
  // 行永远显示"准备中"，测不到解析状态的分支。
  uploadFileMock.mockImplementation(async (_memberId, _file, onProgress) => {
    onProgress("queued", 100);
    return { documentId: "doc-a", duplicate: false, duplicateStatus: null };
  });
  useDocumentsMock.mockReset();
  useDocumentsMock.mockReturnValue(docs("processing"));
});
// 本仓未启用 Testing Library 自动清理（vitest 未开 globals），必须手动卸载，
// 否则上一条用例的 provider/弹窗残留在 document 里，下一条 getByText 命中多个。
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("UploadProvider", () => {
  it("文档进入 processing 时对应上传项整行消失", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderProvider();
    await user.click(screen.getByText("add"));
    await user.click(screen.getByText("open"));

    // 上传完成、文档转 processing ⇒ 该行不再在弹窗里占位（用户裁定：解析进度归资料卡片）
    await waitFor(() => expect(screen.queryByText("a.jpg")).toBeNull());
    expect(screen.queryByText("解析中")).toBeNull();
  });

  it("文档仍是 pending 时保留该行并显示等待解析", async () => {
    useDocumentsMock.mockReturnValue(docs("pending"));
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderProvider();
    await user.click(screen.getByText("add"));
    await user.click(screen.getByText("open"));

    // pending 仍属「提交是否成功」的可观察窗口，必须留着
    await waitFor(() => expect(screen.getByText("a.jpg")).toBeTruthy());
    expect(screen.getByText("等待解析")).toBeTruthy();
  });

  it("文档从留在弹窗的状态进入 done 时对应上传项被移除", async () => {
    // pointerEventsCheck 关闭：弹窗打开时 Radix 会给 <body> 加 pointer-events:none，
    // 而 open/add 触发按钮是弹窗的兄弟节点（在弹窗外），否则 userEvent 会判为不可点。
    // 用 pending 起步：这是当前唯一「已上传但仍留在弹窗」的解析状态（processing 起已整行移除）。
    useDocumentsMock.mockReturnValue(docs("pending"));
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderProvider();
    // 次序：先入队（弹窗关闭时），再打开查看。模态弹窗打开时点击弹窗外的按钮会被
    // Radix 判为"点击外部"而立即关闭弹窗，故 add 必须早于 open——队列状态与弹窗开合无关。
    await user.click(screen.getByText("add"));
    await user.click(screen.getByText("open"));
    // 上传完成、文档 pending → 行仍在，显示「等待解析」
    await waitFor(() => expect(screen.getByText("a.jpg")).toBeTruthy());
    expect(screen.getByText("等待解析")).toBeTruthy();

    // 文档转 done → effect 调 removeItem → 行消失
    useDocumentsMock.mockReturnValue(docs("done"));
    // 改 mock 返回值不会自行触发 provider 重渲；setOpen(true) 在弹窗已开时被 React 跳过，
    // 故用 Escape 关闭再打开强制一次重渲，让移除 effect 观察到 done 状态并清掉该行。
    await user.keyboard("{Escape}");
    await user.click(screen.getByText("open"));
    await waitFor(() => expect(screen.queryByText("a.jpg")).toBeNull());
  });

  it("再次打开弹窗不清空在途项（不再 reset）", async () => {
    useDocumentsMock.mockReturnValue(docs("pending"));
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderProvider();
    await user.click(screen.getByText("add"));
    await user.click(screen.getByText("open"));
    await waitFor(() => expect(screen.getByText("a.jpg")).toBeTruthy());

    // 关闭再打开：行仍在（旧实现会因 reset 清空）
    await user.keyboard("{Escape}");
    await user.click(screen.getByText("open"));
    expect(screen.getByText("a.jpg")).toBeTruthy();
  });
});
