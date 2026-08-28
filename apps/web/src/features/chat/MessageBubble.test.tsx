import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Citation } from "@medory/shared";
import { MessageBubble } from "./MessageBubble";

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

describe("MessageBubble", () => {
  it("assistant 消息渲染 Markdown 与 GFM（加粗/删除线/表格）", () => {
    render(
      <MessageBubble
        role="assistant"
        content={"**重点** ~~划掉~~\n\n| 项目 | 值 |\n| --- | --- |\n| 空腹血糖 | 6.1 |"}
      />
    );

    expect(screen.getByText("重点").tagName).toBe("STRONG");
    expect(screen.getByText("划掉").tagName).toBe("DEL");
    expect(document.querySelector("table")).toBeTruthy();
    expect(screen.getByText("空腹血糖")).toBeTruthy();
  });

  it("不渲染原始 HTML（默认转义，无 img 注入）", () => {
    render(<MessageBubble role="assistant" content={'<img src="x" onerror="alert(1)" />'} />);

    expect(screen.queryByRole("img")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    // 原始标记以纯文本形式可见，不会被静默吞掉
    expect(screen.getByText(/<img/)).toBeTruthy();
  });

  it("assistant 消息渲染引用卡（任务 9 接管原占位 slot）", () => {
    render(<MessageBubble role="assistant" content="正文" citations={[citation]} />);

    expect(screen.getByTestId("citation-card")).toBeTruthy();
    expect(screen.getByText("化验单.pdf")).toBeTruthy();
    expect(screen.getByText(/空腹血糖 6\.1/)).toBeTruthy();
    // 隐藏占位不复存在
    expect(document.querySelector('[data-testid="citation-slot"]')).toBeNull();
  });

  it("无引用时不渲染引用区", () => {
    render(<MessageBubble role="assistant" content="正文" />);

    expect(screen.queryByTestId("citation-card")).toBeNull();
    expect(screen.queryByTestId("citation-slot")).toBeNull();
  });

  it("user 与 assistant 气泡位置/配色区分", () => {
    const user = render(<MessageBubble role="user" content="问" />).container.firstElementChild
      ?.firstElementChild as HTMLElement;
    const assistant = render(<MessageBubble role="assistant" content="答" />).container.firstElementChild
      ?.firstElementChild as HTMLElement;

    expect(user.className).toContain("bg-accent");
    expect(assistant.className).toContain("bg-card");
  });
});
