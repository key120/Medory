import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, type NavigateFunction } from "react-router-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { LandingPage } from "./LandingPage";
import { useMe } from "@/features/auth/useAuth";

// 项目未全局注册 jest-dom；断言「仍在文档中」时直接对 element 断言，不引入额外依赖。
const inDocument = (el: Element | null) => el !== null && document.body.contains(el);

vi.mock("@/features/auth/useAuth", () => ({
  useMe: vi.fn(),
}));

// vi.mock 工厂会被提升到文件顶层执行，故引用变量必须经 vi.hoisted 声明。
const { navigateMock } = vi.hoisted(() => ({ navigateMock: vi.fn() as unknown as NavigateFunction }));
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

function renderPage() {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/"]}>
        <LandingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

// 每个用例独立 render；前序用例的 DOM 若未清理会让 getByRole/getByText 匹配到多份。
afterEach(() => {
  cleanup();
});

describe("LandingPage", () => {
  it("未登录显示「登录」，点击跳 /login", async () => {
    vi.mocked(useMe).mockReturnValue({ data: null, isLoading: false } as never);
    renderPage();
    const btn = await screen.findByRole("button", { name: /登录/ });
    await userEvent.click(btn);
    expect(navigateMock).toHaveBeenCalledWith("/login");
  });

  it("已登录显示「进入产品」，点击跳 /app", async () => {
    vi.mocked(useMe).mockReturnValue({ data: { user: { email: "a@b.c" } }, isLoading: false } as never);
    renderPage();
    const btn = await screen.findByRole("button", { name: /进入产品/ });
    await userEvent.click(btn);
    expect(navigateMock).toHaveBeenCalledWith("/app");
  });

  it("初始展示第 1 页标题；点击第 3 个圆点跳第 3 页", async () => {
    vi.mocked(useMe).mockReturnValue({ data: null, isLoading: false } as never);
    renderPage();
    expect(inDocument(screen.getByText("家庭多成员建档"))).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: /跳到第 3 页/ }));
    expect(inDocument(screen.getByText("AI 有引用可溯源问答"))).toBe(true);
  });

  it("滚轮向下步进到第 2 页", () => {
    vi.mocked(useMe).mockReturnValue({ data: null, isLoading: false } as never);
    renderPage();
    const root = document.querySelector(".relative.flex.h-screen")!;
    fireEvent.wheel(root, { deltaY: 120 });
    expect(inDocument(screen.getByText("上传医疗资料"))).toBe(true);
  });
});
