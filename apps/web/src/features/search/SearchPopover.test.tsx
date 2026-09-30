import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchResults } from "@medory/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SearchPopover } from "./SearchPopover";

const results: SearchResults = {
  members: [{ id: "member-a", name: "妈妈" }],
  conversations: [
    { id: "conv-a", member_id: "member-a", member_name: "妈妈", title: "血糖咨询" },
  ],
  documents: [
    { id: "doc-a", member_id: "member-a", member_name: "妈妈", file_name: "化验单.pdf" },
  ],
};

const emptyResults: SearchResults = { members: [], conversations: [], documents: [] };

function LocationProbe() {
  return <output aria-label="当前路由">{useLocation().pathname}</output>;
}

// 收起态（side="right"）的触发器带 Radix Tooltip，必须有 TooltipProvider 祖先，
// 否则 Radix 直接抛「must be used within TooltipProvider」。生产里由 AppShell 提供。
function renderPopover(side: "bottom" | "right" = "bottom") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter initialEntries={["/"]}>
          <SearchPopover side={side} />
          <LocationProbe />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

// 说明：这里刻意用真实计时器。fake timers + userEvent + Radix Popover 组合会让
// userEvent 内部等待永远挂起（实测 9/9 超时）；而 userEvent.setup({ delay: null })
// 让输入瞬时完成，「防抖期内未发请求」断言没有竞态，防抖触发用真实 400ms 等待验证。
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify(results), { status: 200 }))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setupUser() {
  return userEvent.setup({ delay: null });
}

async function openPanel(triggerName: RegExp | string) {
  const user = setupUser();
  await user.click(screen.getByRole("button", { name: triggerName }));
  return user;
}

async function typeQuery(query: string) {
  const input = screen.getByLabelText("搜索档案、会话、资料");
  await setupUser().type(input, query);
  // 等过 250ms 防抖窗口
  await new Promise((resolve) => setTimeout(resolve, 400));
  return input;
}

describe("SearchPopover", () => {
  it("输入做防抖：停顿不足 250ms 不发请求，停顿后才发且只发一次", async () => {
    renderPopover();
    const user = await openPanel("搜索");

    const input = screen.getByLabelText("搜索档案、会话、资料");
    await user.type(input, "妈妈");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      "/api/search?q=%E5%A6%88%E5%A6%88",
      expect.objectContaining({ credentials: "include" })
    );
    expect(screen.getByRole("button", { name: "妈妈" })).toBeTruthy();
  });

  it("结果按档案/会话/资料三组展示", async () => {
    renderPopover();
    await openPanel("搜索");
    await typeQuery("妈妈");

    expect(screen.getByRole("heading", { name: "档案" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "会话" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "资料" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "妈妈" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /血糖咨询/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /化验单\.pdf/ })).toBeTruthy();
  });

  it("空输入只显示提示，不发请求", async () => {
    renderPopover();
    await openPanel("搜索");

    expect(screen.getByText(/输入关键词/)).toBeTruthy();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("无结果显示空态文案", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify(emptyResults), { status: 200 })
    );
    renderPopover();
    await openPanel("搜索");
    await typeQuery("不存在");

    expect(screen.getByText("未找到匹配结果")).toBeTruthy();
  });

  it("请求失败显示错误态", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: "HTTP_500" }), { status: 500 })
    );
    renderPopover();
    await openPanel("搜索");
    await typeQuery("妈妈");

    expect(screen.getByText("搜索失败，请稍后重试")).toBeTruthy();
  });

  it("点击档案结果导航到成员主页并关闭弹层", async () => {
    renderPopover();
    const user = await openPanel("搜索");
    await typeQuery("妈妈");

    await user.click(screen.getByRole("button", { name: "妈妈" }));

    expect(screen.getByLabelText("当前路由").textContent).toBe("/app/members/member-a");
    expect(screen.queryByLabelText("搜索档案、会话、资料")).toBeNull();
  });

  it("点击会话结果导航到成员作用域会话路由", async () => {
    renderPopover();
    const user = await openPanel("搜索");
    await typeQuery("妈妈");

    await user.click(screen.getByRole("button", { name: /血糖咨询/ }));

    expect(screen.getByLabelText("当前路由").textContent).toBe(
      "/app/members/member-a/conversations/conv-a"
    );
  });

  it("点击资料结果导航到成员资料页（不虚构文档详情路由）", async () => {
    renderPopover();
    const user = await openPanel("搜索");
    await typeQuery("妈妈");

    await user.click(screen.getByRole("button", { name: /化验单\.pdf/ }));

    expect(screen.getByLabelText("当前路由").textContent).toBe("/app/members/member-a/documents");
  });

  it("收起态图标入口共用同一个弹层内容", async () => {
    renderPopover("right");
    await openPanel("搜索");
    await typeQuery("妈妈");

    expect(screen.getByRole("button", { name: "妈妈" })).toBeTruthy();
  });
});
