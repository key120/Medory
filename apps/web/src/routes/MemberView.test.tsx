import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentSummary, MemberDetail } from "@medory/shared";
import { MemberView } from "./MemberView";
import { UploadProvider } from "@/features/documents/UploadProvider";
import { useMember } from "@/features/members/useMembers";
import { useDocuments } from "@/features/documents/useDocuments";
import { useParseEvents } from "@/features/documents/useParseEvents";

vi.mock("@/features/members/useMembers", () => ({ useMember: vi.fn() }));
vi.mock("@/features/documents/useDocuments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/documents/useDocuments")>();
  return { ...actual, useDocuments: vi.fn() };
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

  it("不提前渲染 M3 会话框", () => {
    renderView();

    expect(screen.queryByPlaceholderText(/提问|问问/)).toBeNull();
  });
});
