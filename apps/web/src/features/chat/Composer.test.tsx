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

  it("无顶部分割线；发送按钮绝对定位在输入框内，输入框独占整行宽度", () => {
    const { container } = render(<Composer onSend={vi.fn()} />);
    const row = container.firstElementChild as HTMLElement;
    const area = screen.getByRole("textbox", { name: /输入健康问题/ });
    const send = screen.getByRole("button", { name: /发送/ });

    // 分割线只由身份条底边承担，输入框上方不再重复一条
    expect(row.className).not.toContain("border-t");
    // 按钮进框内靠 relative/absolute；退回 flex 并排就等于按钮又跑到框外去了
    expect(row.className).toContain("relative");
    expect(send.className).toContain("absolute");
    // 输入框占满整行 ⇒ 它的宽度正好是过去「输入框 + 间距 + 按钮」的总宽
    expect(area.className).toContain("w-full");
    expect(area.className).not.toContain("flex-1");
    // 右侧给按钮让出 56px（按钮 44 + 右间距 6 + 字距 6），文字绝不钻到按钮底下
    expect(area.className).toContain("pr-14");
    expect(area.className).toContain("text-base");
  });

  it("发送按钮钉在输入框底部，内容加高时不随之上移", () => {
    render(<Composer onSend={vi.fn()} />);
    const send = screen.getByRole("button", { name: /发送/ });
    const row = send.parentElement as HTMLElement;

    // bottom-1.5 = 6px =（56 - 44）/ 2：单行时看着是居中的，加高时按钮原地不动。
    // 换成 items-center 或 top-* 定位，按钮就会随输入框长高往上飘。
    expect(send.className).toContain("bottom-1.5");
    expect(send.className).toContain("right-1.5");
    expect(send.className).not.toMatch(/\btop-/);
    expect(row.className).not.toContain("items-center");
  });

  it("空输入时输入框 56px 高、发送按钮仍是 44px 档且只占一行", () => {
    render(<Composer onSend={vi.fn()} />);
    const area = screen.getByRole("textbox", { name: /输入健康问题/ }) as HTMLTextAreaElement;
    const send = screen.getByRole("button", { name: /发送/ });

    expect(area.rows).toBe(1);
    // 56 = leading-6(24) + py-[15px]×2(30) + border(2)。三者是一套，动一个就要重算，
    // 否则首帧按 min-h 画一遍再跳到 scrollHeight 实测高度。
    expect(area.className).toContain("min-h-14");
    expect(area.className).toContain("py-[15px]");
    expect(area.className).toContain("leading-6");
    // 圆角定值 28 = 56/2：单行时两端是完整半圆。rounded-full / rounded-pill 的半径会
    // 随高度一起长，多行时两端鼓成夸张的大半圆，所以不能换成它们。
    expect(area.className).toContain("rounded-[28px]");
    // 按钮尺寸不随输入框变高而改变
    expect(send.className).toContain("h-11");
    expect(send.className).toContain("w-11");
  });

  it("换行时按 scrollHeight 自动加高，删回去也会缩回来", async () => {
    // jsdom 不做布局、scrollHeight 恒 0：接管这个 getter 来验证高度确实跟着内容走。
    // 模拟真实浏览器的关键性质——scrollHeight 不会小于已经写死的 height，
    // 所以"先置 auto 再量"这一步若被省掉，下面的缩回断言就会红。
    let contentHeight = 56;
    const spy = vi
      .spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLTextAreaElement) {
        const explicit = Number.parseFloat(this.style.height);
        return Number.isNaN(explicit) ? contentHeight : Math.max(contentHeight, explicit);
      });
    const user = userEvent.setup();
    render(<Composer onSend={vi.fn()} />);
    const area = screen.getByRole("textbox", { name: /输入健康问题/ }) as HTMLTextAreaElement;

    contentHeight = 104;
    await user.type(area, "第一行{Shift>}{Enter}{/Shift}第二行");
    expect(area.style.height).toBe("104px");
    // 靠加高容纳内容，不靠内部滚动条（resize 也不给用户手动拖）
    expect(area.className).toContain("resize-none");

    contentHeight = 56;
    await user.clear(area);
    expect(area.style.height).toBe("56px");
    spy.mockRestore();
  });
});
