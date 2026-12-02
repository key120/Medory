import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewConversationButton } from "./NewConversationButton";

const { navigate, createConversation, useCreateConversationSpy, isPending } = vi.hoisted(() => ({
  navigate: vi.fn(),
  createConversation: vi.fn(),
  useCreateConversationSpy: vi.fn(),
  // 可变盒子：mock 工厂在模块求值时就固定了，只能靠它在用例里切 isPending
  isPending: { value: false },
}));

vi.mock("@/features/chat/useConversations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/chat/useConversations")>();
  return {
    ...actual,
    useCreateConversation: (memberId: string | undefined) => {
      useCreateConversationSpy(memberId);
      return { mutateAsync: createConversation, isPending: isPending.value };
    },
  };
});
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => navigate };
});

afterEach(() => {
  cleanup();
  isPending.value = false;
});

const created = {
  id: "conv-9",
  member_id: "member-1",
  title: "与妈妈的会话",
  created_at: 1,
  updated_at: 1,
  message_count: 0,
};

describe("NewConversationButton", () => {
  it("以传入的 memberId 装配 mutation（成员身份不从别处推）", () => {
    render(<NewConversationButton memberId="member-1" />);

    expect(useCreateConversationSpy).toHaveBeenCalledWith("member-1");
  });

  it("建会话成功后导航到该成员作用域下的新会话", async () => {
    createConversation.mockResolvedValue(created);
    const user = userEvent.setup();
    render(<NewConversationButton memberId="member-1" />);

    await user.click(screen.getByRole("button", { name: /新建会话/ }));

    expect(createConversation).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/app/members/member-1/conversations/conv-9"));
  });

  it("失败时用 role=alert 播报，且绝不导航", async () => {
    createConversation.mockRejectedValueOnce(new Error("NETWORK"));
    navigate.mockClear();
    const user = userEvent.setup();
    render(<NewConversationButton memberId="member-1" />);

    await user.click(screen.getByRole("button", { name: /新建会话/ }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("新建会话失败");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("重试成功后清掉上一次的错误播报", async () => {
    createConversation.mockRejectedValueOnce(new Error("NETWORK")).mockResolvedValue(created);
    const user = userEvent.setup();
    render(<NewConversationButton memberId="member-1" />);

    await user.click(screen.getByRole("button", { name: /新建会话/ }));
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: /新建会话/ }));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("mutation 在途时按钮禁用（防连点建出多个空会话）", () => {
    isPending.value = true;
    render(<NewConversationButton memberId="member-1" />);

    expect((screen.getByRole("button", { name: /新建会话/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("无 memberId 时点击不发请求也不导航", async () => {
    createConversation.mockClear();
    navigate.mockClear();
    const user = userEvent.setup();
    render(<NewConversationButton memberId={undefined} />);

    await user.click(screen.getByRole("button", { name: /新建会话/ }));

    expect(createConversation).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("默认线框样式，且不额外包一层容器（Fragment：不吞掉调用点的 flex gap）", () => {
    const { container } = render(<NewConversationButton memberId="member-1" />);
    const button = screen.getByRole("button", { name: /新建会话/ });

    // 判别必须按 token 拆：outline 的 hover:bg-accent / hover:text-white 分别是
    // bg-accent / text-white 的子串，对整串 className 做 toContain 会在 outline 上假通过。
    const classes = button.className.split(" ");
    expect(classes).toContain("border-accent");
    expect(classes).toContain("bg-transparent");
    expect(classes).not.toContain("bg-accent");
    // 三处调用点统一 36px（Button 的 sm = h-9）；size 写死在组件里，这里一次钉住三处
    expect(classes).toContain("h-9");
    expect(classes).not.toContain("h-10");
    // 顶层直接就是按钮本身（无错误时 Fragment 只产出它）
    expect(container.firstElementChild).toBe(button);
  });

  it('传 variant="default" 时渲染实心样式', () => {
    render(<NewConversationButton memberId="member-1" variant="default" />);
    const button = screen.getByRole("button", { name: /新建会话/ });

    const classes = button.className.split(" ");
    expect(classes).toContain("bg-accent");
    expect(classes).not.toContain("bg-transparent");
    expect(classes).not.toContain("border-accent");
  });
});
