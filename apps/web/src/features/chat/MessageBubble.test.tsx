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

  it("Markdown 图片语法不生成 img、不发任何网络请求（隐私外传边界）", () => {
    render(
      <MessageBubble
        role="assistant"
        content={"![图表](https://evil.example.com/track?dx=糖尿病)\n\n正文继续"}
      />
    );

    expect(document.querySelector("img")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(document.querySelector("video")).toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
    // URL 本身不作为资源地址出现（不渲染成可自动加载的替代媒体）
    expect(document.querySelector('[src]')).toBeNull();
    // 图说退化为纯文本：alt 可读，正文保留
    expect(screen.getByText("图表")).toBeTruthy();
    expect(screen.getByText("正文继续")).toBeTruthy();
  });

  it("相对地址与 data: URL 的图片同样不生成 img（图片禁用不依赖 URL 形态）", () => {
    render(<MessageBubble role="assistant" content={"![a](/local.png) ![b](data:image/png;base64,xxx)"} />);

    expect(document.querySelector("img")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(document.querySelector('[src]')).toBeNull();
  });

  it("user 消息里的图片语法同样不生成 img", () => {
    render(<MessageBubble role="user" content={"![贴图](https://evil.example.com/x.png)"} />);

    expect(document.querySelector("img")).toBeNull();
  });

  it("assistant 消息渲染引用卡（任务 9 接管原占位 slot）", () => {
    render(<MessageBubble role="assistant" content="正文" citations={[citation]} />);

    expect(screen.getByTestId("citation-card")).toBeTruthy();
    expect(screen.getByText("化验单.pdf")).toBeTruthy();
    // 引用卡只给文件名 + 就诊日期，原文摘录留给预览抽屉
    expect(screen.queryByText(/空腹血糖/)).toBeNull();
    // 隐藏占位不复存在
    expect(document.querySelector('[data-testid="citation-slot"]')).toBeNull();
  });

  it("正文里的 cite 标记不显示给用户，出处只走引用卡", () => {
    render(
      <MessageBubble
        role="assistant"
        content={'空腹血糖 6.1 mmol/L <cite id="doc-1:0"/>'}
        citations={[citation]}
      />
    );

    // 标记本身一个字符都不该出现（react-markdown 不渲染 HTML ⇒ 未剥离时会以纯文本露出）
    expect(document.body.textContent).not.toContain("<cite");
    expect(document.body.textContent).not.toContain("doc-1:0");
    expect(screen.getByText(/空腹血糖 6\.1 mmol\/L/)).toBeTruthy();
    // 出处仍在：剥标记不等于丢引用
    expect(screen.getByTestId("citation-card")).toBeTruthy();
  });

  it("流式草稿：尾部截断的半个标记也不外泄", () => {
    render(<MessageBubble role="assistant" content={'总额 188.40 元 <cite id="1ae'} streaming />);

    expect(document.body.textContent).not.toContain("<cite");
    expect(document.body.textContent).not.toContain("1ae");
    expect(screen.getByText(/总额 188\.40 元/)).toBeTruthy();
  });

  it("定稿正文（非流式）末尾的小于号原样保留，不被当成半个标记吃掉", () => {
    render(<MessageBubble role="assistant" content="空腹血糖 <" />);

    expect(screen.getByText(/空腹血糖 </)).toBeTruthy();
  });

  it("user 气泡的正文同样不显示 cite 语法", () => {
    render(<MessageBubble role="user" content={'我的血糖 <cite id="x:0"/> 如何'} />);

    expect(document.body.textContent).not.toContain("<cite");
  });

  it("无引用时不渲染引用区", () => {
    render(<MessageBubble role="assistant" content="正文" />);

    expect(screen.queryByTestId("citation-card")).toBeNull();
    expect(screen.queryByTestId("citation-slot")).toBeNull();
  });

  it("user 与 assistant 气泡位置/配色区分：提问浅绿大圆角，回答整宽无卡片", () => {
    const user = render(<MessageBubble role="user" content="问" />).container.firstElementChild
      ?.firstElementChild as HTMLElement;
    const assistant = render(<MessageBubble role="assistant" content="答" />).container.firstElementChild
      ?.firstElementChild as HTMLElement;

    // 提问：浅绿底 + 深色字（浅底上不能留白字）+ 大圆角 + 限宽，且不带阴影
    expect(user.className).toContain("bg-green-light");
    expect(user.className).toContain("text-ink");
    expect(user.className).toContain("rounded-3xl");
    expect(user.className).toContain("max-w-[85%]");
    expect(user.className).not.toContain("shadow-");

    // 回答：与页面同底（视觉上没有卡片）+ 整宽 + 无阴影，且不再限宽
    expect(assistant.className).toContain("bg-canvas");
    expect(assistant.className).toContain("w-full");
    expect(assistant.className).not.toContain("shadow-");
    expect(assistant.className).not.toContain("max-w-");

    // 两侧正文字号统一 16px
    expect(user.className).toContain("text-base");
    expect(assistant.className).toContain("text-base");
  });
});
