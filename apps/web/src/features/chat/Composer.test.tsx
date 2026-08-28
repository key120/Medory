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
});
