import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, act } from "@testing-library/react";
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

  it("失效重取落地窗口：服务端已有同内容 user 行时原样返回，不重复显示也不换 id", () => {
    const serverUser = message("srv-1", "user", "最近血糖如何？");
    const assistant = message("srv-2", "assistant", "答");
    const merged = mergeVisibleMessages([serverUser, assistant], pending);

    expect(merged).toHaveLength(2);
    // 保留服务端行的 id：换成 optimistic-1 会让同内容气泡卸载重挂（问题"又闪一下"）
    expect(merged[0].id).toBe("srv-1");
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

  it("滚动容器整宽、可读宽度落在内层居中列（滚动条因此贴视口右缘）", () => {
    const { container } = render(<MessageList messages={[message("a", "user", "问题")]} />);
    const scroller = container.firstElementChild as HTMLElement;

    // 外层只负责滚动，绝不能限宽——限了滚动条就会跟着列被推到中间
    expect(scroller.className).toContain("overflow-y-auto");
    expect(scroller.className).not.toContain("max-w-");

    // 内层才是那条 max-w-3xl 居中列
    const column = scroller.firstElementChild as HTMLElement;
    expect(column.className).toContain("mx-auto");
    expect(column.className).toContain("max-w-3xl");
    expect(column.textContent).toContain("问题");
  });

  it("流式草稿渲染为 assistant 气泡", () => {
    render(<MessageList messages={[]} draft="部分回答" isStreaming />);

    expect(screen.getByText("部分回答")).toBeTruthy();
  });

  it("空草稿时显示「正在思考」+ 三个会动的小点（文案本身不动）", () => {
    render(<MessageList messages={[]} draft="" isStreaming />);

    const label = screen.getByText(/正在思考/);
    expect(label.textContent).toBe("正在思考");
    // 动效只在点上：文案容器自己不能带动画类
    expect(label.className).not.toContain("animate-");

    const dots = screen.getAllByTestId("thinking-dot");
    expect(dots).toHaveLength(3);
    expect(dots.every((dot) => dot.className.includes("animate-bounce"))).toBe(true);
    // 三点必须错开延迟，否则是齐动、看不出"依次起落"
    expect(dots.map((dot) => dot.style.animationDelay)).toEqual(["0ms", "160ms", "320ms"]);
  });

  it("非流式状态不渲染草稿", () => {
    render(<MessageList messages={[]} draft={null} isStreaming={false} />);

    expect(screen.queryByText(/正在思考/)).toBeNull();
  });

  it("传入 thinkingStartedAt 时显示动态思考秒数，随时间递增（秒数 aria-hidden，不进 aria-live 播报）", () => {
    vi.useFakeTimers();
    try {
      const started = Date.now();
      render(<MessageList messages={[]} draft="" isStreaming thinkingStartedAt={started} />);

      const status = screen.getByRole("status");
      expect(status.textContent).toContain("正在思考");
      expect(status.textContent).toContain("0s");

      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.getByRole("status").textContent).toContain("5s");

      // 秒数是纯装饰：aria-hidden，无障碍名保持「正在思考」，不因每秒变化反复播报
      const seconds = screen.getByText(/（\d+s）/);
      expect(seconds.getAttribute("aria-hidden")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("服务端 assistant 行落地后立刻停渲本地草稿，绝不出现两份回答", () => {
    // 重取已落地（末尾是 assistant 行），但 pendingTurn 还没清 ⇒ draft 仍传进来
    render(
      <MessageList
        messages={[message("a", "user", "问题"), message("b", "assistant", "完整回答")]}
        draft="完整回答"
        isStreaming
      />
    );

    expect(screen.getAllByText("完整回答")).toHaveLength(1);
    // 这段窗口里也不该退回思考中占位
    expect(screen.queryByTestId("thinking-dot")).toBeNull();
  });

  it("流结束到重取落地之间（isStreaming 已 false）草稿仍在，回答不会整段消失", () => {
    render(<MessageList messages={[message("a", "user", "问题")]} draft="部分回答" isStreaming={false} />);

    expect(screen.getByText("部分回答")).toBeTruthy();
  });

  it("草稿以 streaming 渲染：尾部截断的半个 cite 标记不外泄", () => {
    render(<MessageList messages={[]} draft={'总额 188.40 元 <cite id="1ae'} isStreaming />);

    expect(document.body.textContent).not.toContain("<cite");
    expect(screen.getByText(/总额 188\.40 元/)).toBeTruthy();
  });

  it("服务端消息不按 streaming 渲染：定稿正文末尾的小于号保留", () => {
    render(<MessageList messages={[message("a", "assistant", "空腹血糖 <")]} />);

    expect(screen.getByText(/空腹血糖 </)).toBeTruthy();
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
