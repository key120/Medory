import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ConversationDetail, MemberDetail, Message } from "@medory/shared";
import { ConversationView } from "./ConversationView";
import { useMember } from "@/features/members/useMembers";
import { useConversation } from "@/features/chat/useConversations";
import { useChatStream } from "@/features/chat/useChatStream";

const { navigate, createConversation } = vi.hoisted(() => ({
  navigate: vi.fn(),
  createConversation: vi.fn(),
}));

vi.mock("@/features/members/useMembers", () => ({ useMember: vi.fn() }));
// 本文件整体替换 useConversations 模块，所以「新建会话」按钮用到的
// useCreateConversation 也得在这里给出——漏了它按钮会在渲染时就抛。
vi.mock("@/features/chat/useConversations", () => ({
  useConversation: vi.fn(),
  useCreateConversation: () => ({ mutateAsync: createConversation, isPending: false }),
}));
vi.mock("@/features/chat/useChatStream", () => ({ useChatStream: vi.fn() }));
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useParams: () => ({ memberId: "member-1", conversationId: "conv-1" }),
    useNavigate: () => navigate,
  };
});

afterEach(cleanup);

const member: MemberDetail = {
  id: "member-1",
  name: "妈妈",
  gender: "female",
  birth_date: "1980-08-28",
  height_cm: null,
  weight_kg: null,
  blood_type: null,
  chronic_conditions: [],
  allergies: [],
  long_term_meds: [],
  notes: null,
  created_at: 1,
  updated_at: 1,
};

function message(id: string, role: Message["role"], content: string): Message {
  return {
    id,
    conversation_id: "conv-1",
    member_id: "member-1",
    role,
    content,
    citations: [],
    model: null,
    token_usage: null,
    created_at: 1,
  };
}

const conversation: ConversationDetail = {
  id: "conv-1",
  member_id: "member-1",
  title: "血糖咨询",
  created_at: 1,
  updated_at: 2,
  message_count: 2,
  messages: [message("m1", "user", "最近血糖如何？"), message("m2", "assistant", "空腹 6.1 mmol/L")],
};

function chatMock(overrides: Record<string, unknown> = {}) {
  return {
    send: vi.fn(async () => {}),
    stop: vi.fn(),
    retry: vi.fn(),
    isStreaming: false,
    error: null,
    pendingTurn: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(useMember).mockReturnValue({ data: member, isLoading: false, isError: false } as never);
  vi.mocked(useConversation).mockReturnValue({
    data: conversation,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  } as never);
  vi.mocked(useChatStream).mockReturnValue(chatMock() as never);
});

describe("ConversationView", () => {
  it("以正确的成员/会话 id 装配 hook", () => {
    render(<ConversationView />);

    expect(vi.mocked(useChatStream)).toHaveBeenCalledWith("member-1", "conv-1");
    expect(vi.mocked(useConversation)).toHaveBeenCalledWith("member-1", "conv-1");
  });

  it("渲染成员身份条与全部消息", () => {
    render(<ConversationView />);

    expect(screen.getByText("妈妈")).toBeTruthy();
    expect(screen.getByText("本会话仅参考该成员资料")).toBeTruthy();
    expect(screen.getByText("最近血糖如何？")).toBeTruthy();
    expect(screen.getByText("空腹 6.1 mmol/L")).toBeTruthy();
  });

  it("空会话显示清晰空状态", () => {
    vi.mocked(useConversation).mockReturnValue({
      data: { ...conversation, messages: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
    render(<ConversationView />);

    expect(screen.getByText("还没有消息")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: /输入健康问题/ })).toBeTruthy();
  });

  it("流式错误显示稳定 code 并提供「重新提问」（非幂等重发，文案不叫重试）", async () => {
    const retry = vi.fn();
    const user = userEvent.setup();
    vi.mocked(useChatStream).mockReturnValue(chatMock({ error: "LLM_STREAM_INVALID", retry }) as never);
    render(<ConversationView />);

    expect(screen.getByRole("alert").textContent).toContain("LLM_STREAM_INVALID");
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "重新提问" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("加载失败提示不可达并提供重试（refetch）", async () => {
    const refetch = vi.fn();
    const user = userEvent.setup();
    vi.mocked(useConversation).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch,
    } as never);
    render(<ConversationView />);

    expect(screen.getByText("会话不存在或无权访问")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /重试/ }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("加载中显示过渡态", () => {
    vi.mocked(useConversation).mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
      refetch: vi.fn(),
    } as never);
    render(<ConversationView />);

    expect(screen.getByText("加载会话…")).toBeTruthy();
  });

  it("身份条上挂「新建会话」，点击后建会话并跳到新会话（无需退回档案页）", async () => {
    createConversation.mockResolvedValue({
      id: "conv-9",
      member_id: "member-1",
      title: "与妈妈的会话",
      created_at: 1,
      updated_at: 1,
      message_count: 0,
    });
    const user = userEvent.setup();
    render(<ConversationView />);

    const claim = screen.getByText("本会话仅参考该成员资料");
    const button = screen.getByRole("button", { name: /新建会话/ });
    // 位置：隔离声明右侧
    expect(
      claim.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    await user.click(button);

    expect(createConversation).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/app/members/member-1/conversations/conv-9"));
    // 身份条上的「新建会话」必须走默认 outline：只有成员档案页把它当主 CTA 改实心。
    // token 判别——outline 的 hover:bg-accent 是 bg-accent 的子串，不能整串子串匹配。
    const classes = screen.getByRole("button", { name: /新建会话/ }).className.split(" ");
    expect(classes).toContain("bg-transparent");
    expect(classes).not.toContain("bg-accent");
  });

  it("空会话也能新建会话（入口不随消息数消失）", () => {
    vi.mocked(useConversation).mockReturnValue({
      data: { ...conversation, messages: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
    render(<ConversationView />);

    expect(screen.getByRole("button", { name: /新建会话/ })).toBeTruthy();
  });

  it("把流式状态接到列表与输入框（流式期间 Composer 禁用）", () => {
    vi.mocked(useChatStream).mockReturnValue(
      chatMock({
        isStreaming: true,
        pendingTurn: { user: message("optimistic-1", "user", "新问题"), draft: "部分回" },
      }) as never
    );
    render(<ConversationView />);

    expect(screen.getByText("新问题")).toBeTruthy();
    expect(screen.getByText("部分回")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: /输入健康问题/ }) as HTMLTextAreaElement).disabled).toBe(true);
  });
});
