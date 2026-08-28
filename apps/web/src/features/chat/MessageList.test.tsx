import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Citation, Message } from "@medory/shared";
import { mergeVisibleMessages, MessageList } from "./MessageList";
import { useDocument } from "@/features/documents/useDocuments";

vi.mock("@/features/documents/useDocuments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/documents/useDocuments")>();
  return { ...actual, useDocument: vi.fn() };
});

afterEach(cleanup);

const citation: Citation = {
  doc_id: "doc-1",
  chunk_id: "doc-1:0",
  doc_name: "化验单.pdf",
  doc_date: "2026-03-14",
  quote: "空腹血糖 6.1 mmol/L",
  char_start: 0,
  char_end: 12,
};

function message(id: string, role: Message["role"], content: string, citations: Citation[] = []): Message {
  return {
    id,
    conversation_id: "conv-a",
    member_id: "member-a",
    role,
    content,
    citations,
    model: null,
    token_usage: null,
    created_at: 1,
  };
}

const pending = {
  user: message("optimistic-1", "user", "最近血糖如何？"),
  draft: "",
};

describe("mergeVisibleMessages", () => {
  it("无乐观轮次时原样返回", () => {
    const messages = [message("a", "user", "问"), message("b", "assistant", "答")];
    expect(mergeVisibleMessages(messages, null)).toEqual(messages);
  });

  it("失效重取落地窗口：尾部同内容 user 行被乐观行替换，不重复显示", () => {
    const serverUser = message("srv-1", "user", "最近血糖如何？");
    const assistant = message("srv-2", "assistant", "答");
    const merged = mergeVisibleMessages([serverUser, assistant], pending);

    expect(merged).toHaveLength(2);
    expect(merged[0].id).toBe("optimistic-1");
    expect(merged[1].id).toBe(assistant.id);
  });

  it("服务端还没有本轮消息时，乐观 user 追加到末尾", () => {
    const merged = mergeVisibleMessages([], pending);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe("optimistic-1");
  });

  it("服务端行内容与乐观行不同时不去重，追加到末尾", () => {
    const olderUser = message("srv-0", "user", "上一问");
    const assistant = message("srv-1", "assistant", "上一答");
    const merged = mergeVisibleMessages([olderUser, assistant], pending);

    expect(merged).toHaveLength(3);
    expect(merged[2].id).toBe("optimistic-1");
  });
});

describe("MessageList", () => {
  // useDocument 是模块级 mock：每例前复位成确定的加载态，避免上一例的返回值渗到下一例
  // （姿势对齐 CitationPreviewDrawer.test.tsx 的 beforeEach）。
  beforeEach(() => {
    vi.mocked(useDocument).mockReturnValue({ data: undefined, isLoading: true } as never);
  });

  it("逐一渲染消息气泡", () => {
    render(<MessageList messages={[message("a", "user", "问题"), message("b", "assistant", "回答")]} />);

    expect(screen.getByText("问题")).toBeTruthy();
    expect(screen.getByText("回答")).toBeTruthy();
  });

  it("流式草稿渲染为 assistant 气泡", () => {
    render(<MessageList messages={[]} draft="部分回答" isStreaming />);

    expect(screen.getByText("部分回答")).toBeTruthy();
  });

  it("空草稿时显示思考中占位", () => {
    render(<MessageList messages={[]} draft="" isStreaming />);

    expect(screen.getByText(/正在思考/)).toBeTruthy();
  });

  it("非流式状态不渲染草稿", () => {
    render(<MessageList messages={[]} draft={null} isStreaming={false} />);

    expect(screen.queryByText(/正在思考/)).toBeNull();
  });

  it("点击引用卡打开原件抽屉（抽屉查询以传入的 memberId 为唯一来源）", async () => {
    vi.mocked(useDocument).mockReturnValue({ data: undefined, isLoading: true } as never);
    const user = userEvent.setup();
    render(
      <MessageList
        messages={[message("b", "assistant", "回答正文", [citation])]}
        memberId="member-a"
      />
    );

    await user.click(screen.getByTestId("citation-card"));

    const dialog = screen.getByRole("dialog");
    // 卡片与抽屉标题都会出现文档名，断言限定在抽屉内
    expect(dialog.textContent).toContain("化验单.pdf");
    expect(vi.mocked(useDocument)).toHaveBeenCalledWith("member-a", "doc-1");
  });

  it("未传 memberId 时点击引用卡不渲染抽屉（无成员上下文就没有原件 URL）", async () => {
    const user = userEvent.setup();
    render(<MessageList messages={[message("b", "assistant", "回答正文", [citation])]} />);

    await user.click(screen.getByTestId("citation-card"));

    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
