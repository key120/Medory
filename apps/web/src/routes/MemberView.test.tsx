import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentSummary, MemberDetail } from "@medory/shared";
import { MemberView } from "./MemberView";
import { UploadProvider } from "@/features/documents/UploadProvider";
import { useMember } from "@/features/members/useMembers";
import { useDocuments } from "@/features/documents/useDocuments";
import { useParseEvents } from "@/features/documents/useParseEvents";

const { navigate, createConversation } = vi.hoisted(() => ({
  navigate: vi.fn(),
  createConversation: vi.fn(),
}));

vi.mock("@/features/members/useMembers", () => ({ useMember: vi.fn() }));
vi.mock("@/features/documents/useDocuments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/documents/useDocuments")>();
  return { ...actual, useDocuments: vi.fn() };
});
vi.mock("@/features/documents/useParseEvents", () => ({ useParseEvents: vi.fn() }));
vi.mock("@/features/chat/useConversations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/chat/useConversations")>();
  return {
    ...actual,
    useCreateConversation: () => ({ mutateAsync: createConversation, isPending: false }),
  };
});
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useParams: () => ({ memberId: "member-1" }),
    useNavigate: () => navigate,
  };
});

afterEach(() => cleanup());

const member: MemberDetail = {
  id: "member-1",
  name: "妈妈",
  gender: "female",
  birth_date: "1965-04-03",
  height_cm: 162,
  weight_kg: 55.5,
  blood_type: "O",
  chronic_conditions: ["高血压"],
  allergies: [],
  long_term_meds: [],
  notes: null,
  created_at: 1,
  updated_at: 1,
};

function doc(id: string, overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  return {
    id,
    member_id: "member-1",
    file_name: `${id}.jpg`,
    mime_type: "image/jpeg",
    size_bytes: 10,
    doc_type: "lab_report",
    doc_date: "2026-03-14",
    institution: "浙一医院",
    department: null,
    summary: "摘要",
    parse_status: "done",
    parse_error: null,
    created_at: Number(id.replace(/\D/g, "")) || 1,
    ...overrides,
  };
}

function setDocuments(documents: DocumentSummary[]) {
  vi.mocked(useDocuments).mockReturnValue({ data: documents, isLoading: false } as never);
}

function renderView() {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/members/member-1"]}>
        <UploadProvider memberId="member-1">
          <MemberView />
        </UploadProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.mocked(useMember).mockReturnValue({ data: member, isLoading: false, isError: false } as never);
  vi.mocked(useParseEvents).mockReturnValue(undefined as never);
  setDocuments([]);
});

describe("MemberView", () => {
  it("展示成员画像卡", () => {
    renderView();

    expect(screen.getByRole("heading", { name: "妈妈" })).toBeTruthy();
    expect(screen.getByText("高血压")).toBeTruthy();
  });

  it("不再显示 M2/M3 即将上线占位", () => {
    renderView();

    expect(screen.queryByText(/即将上线/)).toBeNull();
    expect(screen.queryByText(/M2 \/ M3/)).toBeNull();
  });

  it("没有资料时显示上传引导与 Dropzone", () => {
    renderView();

    expect(screen.getByTestId("upload-dropzone")).toBeTruthy();
  });

  it("有资料时显示最近资料列表而不是大 Dropzone", () => {
    setDocuments([doc("doc-1"), doc("doc-2")]);
    renderView();

    expect(screen.queryByTestId("upload-dropzone")).toBeNull();
    expect(screen.getByRole("heading", { name: "最近资料" })).toBeTruthy();
    expect(screen.getByText("doc-1.jpg")).toBeTruthy();
  });

  it("最近资料最多 6 条，并提供查看全部链接", () => {
    setDocuments(Array.from({ length: 9 }, (_v, i) => doc(`doc-${i + 1}`)));
    renderView();

    expect(screen.getAllByTestId(/^doc-thumb$/)).toHaveLength(6);
    expect(screen.getByRole("link", { name: /查看全部/ }).getAttribute("href")).toBe(
      "/members/member-1/documents"
    );
  });

  it("订阅当前成员的解析事件", () => {
    const documents = [doc("doc-1", { parse_status: "processing" })];
    setDocuments(documents);
    renderView();

    expect(vi.mocked(useParseEvents)).toHaveBeenCalledWith("member-1", documents);
  });

  it("成员页内不嵌入聊天输入框（会话在独立路由进行）", () => {
    renderView();

    expect(screen.queryByPlaceholderText(/提问|问问/)).toBeNull();
  });

  it("无文档时同时提供上传引导与「新建会话」入口", () => {
    renderView();

    expect(screen.getByTestId("upload-dropzone")).toBeTruthy();
    expect(screen.getByRole("button", { name: /新建会话/ })).toBeTruthy();
  });

  it("点击「新建会话」后导航到成员作用域的新会话路由", async () => {
    createConversation.mockResolvedValue({
      id: "conv-9",
      member_id: "member-1",
      title: "与妈妈的会话",
      created_at: 1,
      updated_at: 1,
      message_count: 0,
    });
    const user = userEvent.setup();
    renderView();

    await user.click(screen.getByRole("button", { name: /新建会话/ }));

    expect(createConversation).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/members/member-1/conversations/conv-9")
    );
  });

  it("有文档时显示活跃解析（待处理/进行中）数量", () => {
    setDocuments([
      doc("doc-1", { parse_status: "done" }),
      doc("doc-2", { parse_status: "processing" }),
      doc("doc-3", { parse_status: "pending" }),
      doc("doc-4", { parse_status: "failed" }),
    ]);
    renderView();

    expect(screen.getByTestId("active-parse-count").textContent).toContain("2");
  });

  it("活跃解析不阻止新建会话", async () => {
    createConversation.mockResolvedValue({
      id: "conv-9",
      member_id: "member-1",
      title: "与妈妈的会话",
      created_at: 1,
      updated_at: 1,
      message_count: 0,
    });
    setDocuments([doc("doc-1", { parse_status: "processing" })]);
    const user = userEvent.setup();
    renderView();

    await user.click(screen.getByRole("button", { name: /新建会话/ }));

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/members/member-1/conversations/conv-9")
    );
  });

  it("新建会话失败时用 role=alert 播报错误，且不导航到会话路由", async () => {
    // mockRejectedValueOnce：只影响本例，不把拒绝态渗到同文件后续用例
    createConversation.mockRejectedValueOnce(new Error("NETWORK"));
    navigate.mockClear();
    const user = userEvent.setup();
    renderView();

    await user.click(screen.getByRole("button", { name: /新建会话/ }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("新建会话失败");
    expect(navigate).not.toHaveBeenCalled();
  });
});
