import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentSummary, MemberDetail } from "@medory/shared";
import { MemberDocumentsView } from "./MemberDocumentsView";
import { UploadProvider } from "@/features/documents/UploadProvider";
import { useMember } from "@/features/members/useMembers";
import { useDocument, useDocuments } from "@/features/documents/useDocuments";
import { useParseEvents } from "@/features/documents/useParseEvents";

vi.mock("@/features/members/useMembers", () => ({ useMember: vi.fn() }));
vi.mock("@/features/documents/useDocuments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/documents/useDocuments")>();
  return {
    ...actual,
    useDocuments: vi.fn(),
    useDocument: vi.fn(),
    useDeleteDocument: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useReparseDocument: () => ({ mutateAsync: vi.fn(), isPending: false }),
  };
});
vi.mock("@/features/documents/useParseEvents", () => ({ useParseEvents: vi.fn() }));
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, useParams: () => ({ memberId: "member-1" }) };
});

afterEach(() => cleanup());

const member: MemberDetail = {
  id: "member-1",
  name: "妈妈",
  gender: "female",
  birth_date: null,
  height_cm: null,
  weight_kg: null,
  blood_type: null,
  chronic_conditions: [],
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
    created_at: 1,
    ...overrides,
  };
}

function renderView() {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/members/member-1/documents"]}>
        <UploadProvider memberId="member-1">
          <MemberDocumentsView />
        </UploadProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.mocked(useMember).mockReturnValue({ data: member, isLoading: false, isError: false } as never);
  vi.mocked(useParseEvents).mockReturnValue(undefined as never);
  vi.mocked(useDocument).mockReturnValue({ data: undefined, isLoading: false } as never);
  vi.mocked(useDocuments).mockReturnValue({ data: [doc("doc-1")], isLoading: false } as never);
});

describe("MemberDocumentsView", () => {
  it("标题含成员名，明确当前上下文属于谁", () => {
    renderView();

    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("妈妈");
  });

  it("渲染资料网格", () => {
    renderView();

    expect(screen.getByTestId("doc-grid")).toBeTruthy();
    expect(screen.getByText("doc-1.jpg")).toBeTruthy();
  });

  it("点击卡片打开预览 dialog", async () => {
    const user = userEvent.setup();
    renderView();

    await user.click(screen.getByRole("button", { name: /doc-1\.jpg/ }));

    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("空列表显示空态并提供 Dropzone", () => {
    vi.mocked(useDocuments).mockReturnValue({ data: [], isLoading: false } as never);
    renderView();

    expect(screen.getByText("还没有医疗资料")).toBeTruthy();
    expect(screen.getByTestId("upload-dropzone")).toBeTruthy();
  });

  it("订阅当前成员的解析事件", () => {
    const documents = [doc("doc-1", { parse_status: "pending" })];
    vi.mocked(useDocuments).mockReturnValue({ data: documents, isLoading: false } as never);
    renderView();

    expect(vi.mocked(useParseEvents)).toHaveBeenCalledWith("member-1", documents);
  });

  it("返回成员主页的链接指向该成员", () => {
    renderView();

    expect(screen.getByRole("link", { name: /返回/ }).getAttribute("href")).toBe("/members/member-1");
  });
});
