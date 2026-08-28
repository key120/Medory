import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Message } from "@medory/shared";
import { mergeVisibleMessages, MessageList } from "./MessageList";

afterEach(cleanup);

function message(id: string, role: Message["role"], content: string): Message {
  return {
    id,
    conversation_id: "conv-a",
    member_id: "member-a",
    role,
    content,
    citations: [],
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
});
