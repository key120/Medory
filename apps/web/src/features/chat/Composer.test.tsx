import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "./Composer";

afterEach(cleanup);

function renderComposer(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  const onSend = vi.fn();
  render(<Composer onSend={onSend} {...props} />);
  return { onSend };
}

describe("Composer", () => {
  it("Enter 发送：内容 trim 后传给 onSend 并清空输入", async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer();
    const area = screen.getByRole("textbox", { name: /输入健康问题/ }) as HTMLTextAreaElement;

    await user.type(area, "  最近血糖如何？  ");
    await user.type(area, "{Enter}");

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("最近血糖如何？");
    expect(area.value).toBe("");
  });

  it("Shift+Enter 插入换行且不发送", async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer();
    const area = screen.getByRole("textbox", { name: /输入健康问题/ }) as HTMLTextAreaElement;

    await user.type(area, "第一行{Shift>}{Enter}{/Shift}第二行");

    expect(onSend).not.toHaveBeenCalled();
    expect(area.value).toBe("第一行\n第二行");
  });

  it("纯空白内容不发送", async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer();
    const area = screen.getByRole("textbox", { name: /输入健康问题/ });

    await user.type(area, "   ");
    await user.type(area, "{Enter}");

    expect(onSend).not.toHaveBeenCalled();
  });

  it("点击发送按钮同样提交", async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer();
    const area = screen.getByRole("textbox", { name: /输入健康问题/ });

    await user.type(area, "问题");
    await user.click(screen.getByRole("button", { name: /发送/ }));

    expect(onSend).toHaveBeenCalledWith("问题");
  });

  it("流式期间禁用输入与发送按钮", () => {
    renderComposer({ disabled: true });
    expect((screen.getByRole("textbox", { name: /输入健康问题/ }) as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /发送/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("无顶部分割线、发送按钮与输入框垂直居中、输入文字 16px", () => {
    const { container } = render(<Composer onSend={vi.fn()} />);
    const row = container.firstElementChild as HTMLElement;

    // 分割线只由身份条底边承担，输入框上方不再重复一条
    expect(row.className).not.toContain("border-t");
    // items-end 会让按钮贴着输入框底边
    expect(row.className).toContain("items-center");
    expect(row.className).not.toContain("items-end");
    expect(screen.getByRole("textbox", { name: /输入健康问题/ }).className).toContain("text-base");
  });

  it("空输入时输入框与发送按钮等高（都是 44px 档）且只占一行", () => {
    render(<Composer onSend={vi.fn()} />);
    const area = screen.getByRole("textbox", { name: /输入健康问题/ }) as HTMLTextAreaElement;

    expect(area.rows).toBe(1);
    expect(area.className).toContain("min-h-11");
    expect(screen.getByRole("button", { name: /发送/ }).className).toContain("h-11");
  });

  it("换行时按 scrollHeight 自动加高，删回去也会缩回来", async () => {
    // jsdom 不做布局、scrollHeight 恒 0：接管这个 getter 来验证高度确实跟着内容走。
    // 模拟真实浏览器的关键性质——scrollHeight 不会小于已经写死的 height，
    // 所以"先置 auto 再量"这一步若被省掉，下面的缩回断言就会红。
    let contentHeight = 44;
    const spy = vi
      .spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLTextAreaElement) {
        const explicit = Number.parseFloat(this.style.height);
        return Number.isNaN(explicit) ? contentHeight : Math.max(contentHeight, explicit);
      });
    const user = userEvent.setup();
    render(<Composer onSend={vi.fn()} />);
    const area = screen.getByRole("textbox", { name: /输入健康问题/ }) as HTMLTextAreaElement;

    contentHeight = 96;
    await user.type(area, "第一行{Shift>}{Enter}{/Shift}第二行");
    expect(area.style.height).toBe("96px");
    // 靠加高容纳内容，不靠内部滚动条（resize 也不给用户手动拖）
    expect(area.className).toContain("resize-none");

    contentHeight = 44;
    await user.clear(area);
    expect(area.style.height).toBe("44px");
    spy.mockRestore();
  });
});
