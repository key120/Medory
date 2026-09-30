import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary } from "@medory/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ConversationRow } from "./ConversationRow";

const conversation: ConversationSummary = {
  id: "conv-a",
  member_id: "member-a",
  title: "血糖咨询",
  created_at: 1,
  updated_at: 2,
  message_count: 4,
};

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderRow(value: ConversationSummary = conversation) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter initialEntries={["/app/members/member-a"]}>
          <ConversationRow memberId="member-a" conversation={value} />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** 渲染并打开该会话的操作菜单，返回同一个 user 实例供后续交互复用。 */
async function openMenu() {
  renderRow();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: `管理会话 ${conversation.title}` }));
  return user;
}

describe("ConversationRow", () => {
  it("渲染标题并链到成员作用域的会话深路由", () => {
    renderRow();

    const link = screen.getByRole("link", { name: "血糖咨询" });
    expect(link.getAttribute("href")).toBe("/app/members/member-a/conversations/conv-a");
    // 行首标记是 CSS 画的圆圈，不是图标字形——8px 尺寸下描边会糊成实心点
    expect(link.querySelectorAll("svg")).toHaveLength(0);
  });

  it("行首有一个与「健康资料」图标同格的小圆圈标记", () => {
    renderRow();

    const link = screen.getByRole("link", { name: "血糖咨询" });
    const bullet = link.querySelector('[data-testid="conversation-bullet"]');
    expect(bullet).not.toBeNull();
    // 空心圆：圆角 + 描边，不填充；父格 h-4 w-4 与「健康资料」的图标等宽，
    // 所以标题左缘仍与兄弟项对齐（去掉这一格会让整列文字左移）
    expect(bullet!.className).toContain("rounded-full");
    expect(bullet!.parentElement!.className).toContain("w-4");
    // 描边跟随文字色 ⇒ 与「健康资料」的图标共享同一套未选中/选中区分。
    // 换成固定颜色（如 border-black/30）会让圆圈在选中后毫无变化，且整体偏浅。
    expect(bullet!.className).toContain("border-current");
  });

  it("重命名菜单项用文本光标图标，而非与成员编辑重复的 Pencil", async () => {
    await openMenu();

    const rename = screen.getByRole("menuitem", { name: "重命名" });
    const icon = rename.querySelector("svg");
    expect(icon?.getAttribute("class")).toContain("lucide-text-cursor-input");
    expect(icon?.getAttribute("class")).not.toContain("lucide-pencil");
  });

  it("菜单只提供重命名与删除两项", async () => {
    await openMenu();

    const items = screen.getAllByRole("menuitem").map((el) => el.textContent);
    expect(items).toEqual(["重命名", "删除"]);
  });

  it("点重命名后进入行内编辑，输入框预填原标题且内容被全选", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "重命名" }));

    const input = await screen.findByRole("textbox", { name: /重命名会话/ });
    expect((input as HTMLInputElement).value).toBe("血糖咨询");
    expect(document.activeElement).toBe(input);
    // 全选是「一键整条替换」的前提，也是截图里那个高亮态
    expect((input as HTMLInputElement).selectionStart).toBe(0);
    expect((input as HTMLInputElement).selectionEnd).toBe("血糖咨询".length);
    // 编辑态下原链接让位，避免边打字边被导航走
    expect(screen.queryByRole("link", { name: "血糖咨询" })).toBeNull();
  });

  it("回车提交 PATCH 且只带 title", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "重命名" }));
    const input = await screen.findByRole("textbox", { name: /重命名会话/ });

    await user.clear(input);
    await user.type(input, "  空腹血糖复查  {Enter}");

    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1));
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/api/members/member-a/conversations/conv-a");
    expect(init).toMatchObject({ method: "PATCH", credentials: "include" });
    // 首尾空格由前端 trim 掉；body 里绝不出现 member_id / conversation_id 之类的身份字段
    expect(JSON.parse(String(init?.body))).toEqual({ title: "空腹血糖复查" });
  });

  it("Escape 放弃编辑：不发请求且标题回到原值", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "重命名" }));
    const input = await screen.findByRole("textbox", { name: /重命名会话/ });

    await user.clear(input);
    await user.type(input, "改了一半{Escape}");

    expect(await screen.findByRole("link", { name: "血糖咨询" })).toBeTruthy();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("失焦保存（点界面其他区域）", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "重命名" }));
    const input = await screen.findByRole("textbox", { name: /重命名会话/ });

    await user.clear(input);
    await user.type(input, "尿酸随访");
    await user.tab();

    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toEqual({
      title: "尿酸随访",
    });
  });

  it("标题未改动或清空时不发请求", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "重命名" }));
    const input = await screen.findByRole("textbox", { name: /重命名会话/ });

    // 原样回车
    await user.type(input, "{Enter}");
    // 再进一次，清空后回车
    await user.click(screen.getByRole("button", { name: `管理会话 ${conversation.title}` }));
    await user.click(screen.getByRole("menuitem", { name: "重命名" }));
    const again = await screen.findByRole("textbox", { name: /重命名会话/ });
    await user.clear(again);
    await user.type(again, "{Enter}");

    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("删除前先确认，确认后才发 DELETE", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "删除" }));

    // 确认对话框必须点明「问答记录会一并删除」——这是不可撤销操作
    expect(await screen.findByRole("heading", { name: "删除会话" })).toBeTruthy();
    expect(screen.getByText(/问答记录会一并删除/)).toBeTruthy();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1));
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/api/members/member-a/conversations/conv-a");
    expect(init).toMatchObject({ method: "DELETE", credentials: "include" });
  });

  it("确认框里点取消不发请求", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    await user.click(await screen.findByRole("button", { name: "取消" }));

    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("标题被截断时才给全称气泡", async () => {
    const long = { ...conversation, title: "一个非常非常长的会话标题会被侧栏截断掉" };
    // jsdom 没有布局引擎，scrollWidth/clientWidth 恒为 0 ⇒ 必须显式伪造截断态，
    // 否则这条断言在任何实现下都真空通过。
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(400);
    const client = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
    try {
      renderRow(long);
      const user = userEvent.setup();
      await user.hover(screen.getByRole("link", { name: long.title }));
      const tip = await screen.findByRole("tooltip", {}, { timeout: 3000 });
      expect(tip.textContent).toBe(long.title);
    } finally {
      scroll.mockRestore();
      client.mockRestore();
    }
  });

  it("标题没被截断时不给气泡", async () => {
    // scrollWidth === clientWidth（jsdom 默认 0 === 0）即未截断
    renderRow();
    const user = userEvent.setup();
    await user.hover(screen.getByRole("link", { name: "血糖咨询" }));

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
