import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { MemberSummary } from "@medory/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MemoryRouter,
  Outlet,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { useMe, useLogout } from "@/features/auth/useAuth";
import { useMembers } from "@/features/members/useMembers";
import { AppShell } from "./AppShell";

vi.mock("@/features/auth/useAuth", () => ({
  useMe: vi.fn(),
  useLogout: vi.fn(),
}));

vi.mock("@/features/members/useMembers", () => ({
  useMembers: vi.fn(),
}));

vi.mock("@/features/members/MemberTree", () => ({
  MemberTree: ({
    members,
    activeMemberId,
    onEdit,
    onDelete,
  }: {
    members: MemberSummary[];
    activeMemberId?: string;
    onEdit: (member: MemberSummary) => void;
    onDelete: (member: MemberSummary) => void;
  }) => (
    <nav aria-label="展开档案列表">
      <span>active:{activeMemberId ?? "none"}</span>
      {members.map((member) => (
        <div key={member.id}>
          <span>{member.name}</span>
          <button type="button" onClick={() => onEdit(member)}>
            编辑{member.name}
          </button>
          <button type="button" onClick={() => onDelete(member)}>
            删除{member.name}
          </button>
        </div>
      ))}
    </nav>
  ),
}));

vi.mock("@/features/members/MemberFormDialog", () => ({
  MemberFormDialog: (
    props:
      | { mode: "create"; open: boolean; onOpenChange: (open: boolean) => void }
      | {
          mode: "edit";
          member: MemberSummary;
          open: boolean;
          onOpenChange: (open: boolean) => void;
        },
  ) =>
    props.open ? (
      <section role="dialog" aria-label={props.mode === "create" ? "创建档案表单" : "编辑档案表单"}>
        <h2>{props.mode === "create" ? "新建健康档案" : "编辑健康档案"}</h2>
        {props.mode === "edit" && <p>正在编辑：{props.member.name}</p>}
      </section>
    ) : null,
}));

vi.mock("@/features/members/DeleteMemberDialog", () => ({
  DeleteMemberDialog: ({
    member,
    open,
    onDeleted,
  }: {
    member: MemberSummary | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onDeleted: (memberId: string) => void;
  }) =>
    open && member ? (
      <section role="dialog" aria-label="删除健康档案">
        <p>正在删除：{member.name}</p>
        <button type="button" onClick={() => onDeleted(member.id)}>
          完成删除
        </button>
      </section>
    ) : null,
}));

const memberA: MemberSummary = {
  id: "member-a",
  name: "妈妈",
  gender: "female",
  birth_date: "1965-04-03",
  height_cm: 162,
  weight_kg: 55.5,
  blood_type: "O",
  chronic_conditions: ["高血压"],
  allergies: ["青霉素"],
  long_term_meds: ["二甲双胍"],
  notes: null,
  document_count: 3,
  conversation_count: 2,
  created_at: 1,
  updated_at: 1,
};

const memberB: MemberSummary = {
  ...memberA,
  id: "member-b",
  name: "爸爸",
  gender: "male",
};

function LocationProbe() {
  const location = useLocation();
  return <output aria-label="当前路径">{location.pathname}</output>;
}

function LayoutProbe() {
  return (
    <>
      <Outlet />
      <LocationProbe />
    </>
  );
}

function renderShell(path = "/app") {
  // AppShell 现在在选中成员时挂载 UploadProvider（内部用 useUploadQueue → useQueryClient），
  // 所以需要真实的 QueryClient；上传流程本身不在本文件触发。
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<LayoutProbe />}>
            <Route path="/app" element={<AppShell />}>
              <Route path="members/:memberId" element={<p>成员内容</p>} />
              <Route path="members/:memberId/documents" element={<p>资料内容</p>} />
              <Route
                path="members/:memberId/conversations/:conversationId"
                element={<p>会话内容</p>}
              />
            </Route>
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function setMembers(members: MemberSummary[]) {
  vi.mocked(useMembers).mockReturnValue({ data: members, isLoading: false } as never);
}

function pathText() {
  return screen.getByRole("status", { name: "当前路径" }).textContent;
}

describe("AppShell member management", () => {
  afterEach(() => cleanup());

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useMe).mockReturnValue({ data: { user: { email: "owner@example.com" } } } as never);
    vi.mocked(useLogout).mockReturnValue({ mutate: vi.fn() } as never);
    setMembers([memberA, memberB]);
  });

  it("passes the active member and opens edit mode for the selected member", async () => {
    const user = userEvent.setup();
    renderShell("/app/members/member-a");

    expect(screen.getByText("active:member-a")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "编辑妈妈" }));

    expect(screen.getByRole("heading", { name: "编辑健康档案" })).toBeTruthy();
    expect(screen.getByText("正在编辑：妈妈")).toBeTruthy();
  });

  it("收起后账户区仍被压在侧栏最底部（有 flex-1 占位顶着）", async () => {
    const user = userEvent.setup();
    renderShell("/app/members/member-a");
    const aside = document.querySelector("aside")!;
    // 展开态：成员树那块就是撑高的 flex-1
    const grower = (el: Element) => el.className.includes("flex-1");
    expect(Array.from(aside.children).some(grower)).toBe(true);

    await user.click(screen.getByRole("button", { name: "收起侧栏" }));

    const children = Array.from(aside.children);
    // 账户区必须仍是最后一个子元素，且它前面有个撑高的兄弟——否则头像会随
    // 图标轨道上移（成员树在收起态被整块移除，没有东西再撑开中间）
    expect(children.at(-1)?.querySelector('[aria-label="账户菜单"]')).toBeTruthy();
    expect(children.slice(0, -1).some(grower)).toBe(true);
  });

  it("展开态侧栏宽 280px，收起后只剩图标轨", async () => {
    const user = userEvent.setup();
    renderShell("/app/members/member-a");
    const aside = document.querySelector("aside")!;

    // 280px 而非 Tailwind 的 w-64(256px)：会话标题是树里最长的一列，多出的 24px
    // 直接换成 1–2 个可见汉字。改窄回去会让标题更早被 truncate。
    expect(aside.className).toContain("w-[280px]");

    await user.click(screen.getByRole("button", { name: "收起侧栏" }));

    expect(aside.className).toContain("w-14");
    expect(aside.className).not.toContain("w-[280px]");
  });

  it("「新建档案」按钮用全圆角、线框，且宽度过渡的动画包装未被拆掉", () => {
    renderShell("/app/members/member-a");

    const button = screen.getByRole("button", { name: "新建档案" });
    const classes = button.className.split(" ");
    expect(classes).toContain("rounded-pill");
    expect(classes).not.toContain("rounded-lg");
    // 图标与文案作为一组居中
    expect(classes).toContain("justify-center");
    // outline 而非实心；按 token 判，不整串子串匹配
    // （outline 的 hover:bg-accent 是 bg-accent 的子串，整串 toContain 会假通过）
    expect(classes).toContain("bg-transparent");
    expect(classes).toContain("border-accent");
    expect(classes).not.toContain("bg-accent");
    // 统一 36px：Button 的 sm 尺寸就是 h-9。size 缺省会取 h-10（40px），
    // 与同批的「新建会话」「上传资料」（都是 size="sm"）不齐。
    expect(classes).toContain("h-9");
    expect(classes).not.toContain("h-10");
    // 宽度过渡的四件套仍在：wrapper 的 overflow-hidden + delay-75 + fill-mode-both，
    // 按钮自身的 whitespace-nowrap（由 Button base 提供）。
    // 拆掉任一件，56→280px 过渡里「新建档案」会先卷成两行再抖开——jsdom 看不见，
    // 只能靠类名守卫。fill-mode-both 尤其不能漏：animation-fill-mode 默认是 none，
    // 只留 delay-75 的话延迟的 75ms 里元素停在 opacity 1，挤压态照样露出来。
    const wrapper = button.parentElement!;
    expect(wrapper.className).toContain("overflow-hidden");
    expect(wrapper.className).toContain("delay-75");
    expect(wrapper.className).toContain("fill-mode-both");
    expect(classes).toContain("whitespace-nowrap");
  });

  it("收起前后头像的水平位置不变（两态同 px-3、同 p-1、不居中）", async () => {
    const user = userEvent.setup();
    renderShell("/app/members/member-a");
    const footer = () => document.querySelector("aside")!.lastElementChild!.className;
    const trigger = () => screen.getByRole("button", { name: "账户菜单" }).className;

    const beforeFooter = footer();
    const beforeTrigger = trigger();
    await user.click(screen.getByRole("button", { name: "收起侧栏" }));

    // 外层左右内距两态相同；justify-center 会让头像在宽度过渡中随容器漂移，
    // 正是「收起时头像跳一下」的来源，所以两态都不能有它
    expect(beforeFooter).toContain("px-3");
    expect(footer()).toContain("px-3");
    expect(footer()).not.toContain("justify-center");
    // 触发按钮的内距也必须一致，否则头像左边缘仍会差 padding 的量
    expect(beforeTrigger).toContain("p-1");
    expect(trigger()).toContain("p-1");
  });

  it("shows expand, create, search, and member-menu icon buttons when collapsed", async () => {
    const user = userEvent.setup();
    renderShell("/app/members/member-a");

    await user.click(screen.getByRole("button", { name: "收起侧栏" }));

    expect(screen.getByRole("button", { name: "展开侧栏" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建档案" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "搜索" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开档案菜单" })).toBeTruthy();
  });

  it("opens create mode from the collapsed icon button", async () => {
    const user = userEvent.setup();
    renderShell("/app/members/member-a");

    await user.click(screen.getByRole("button", { name: "收起侧栏" }));
    await user.click(screen.getByRole("button", { name: "新建档案" }));

    expect(screen.getByRole("heading", { name: "新建健康档案" })).toBeTruthy();
  });

  it("selects the remaining member after deleting the current one", async () => {
    const user = userEvent.setup();
    renderShell("/app/members/member-a");

    await user.click(screen.getByRole("button", { name: "删除妈妈" }));
    expect(screen.getByText("正在删除：妈妈")).toBeTruthy();
    // 删除成功后 members query 失效重取的结果
    setMembers([memberB]);
    await user.click(screen.getByRole("button", { name: "完成删除" }));

    // 先回到 /app，再由自动选中落到剩下的第一个档案，而不是停在空内容区
    await waitFor(() => expect(pathText()).toBe("/app/members/member-b"));
  });

  it("falls back to the empty state after deleting the last member", async () => {
    const user = userEvent.setup();
    setMembers([memberA]);
    renderShell("/app/members/member-a");

    await user.click(screen.getByRole("button", { name: "删除妈妈" }));
    setMembers([]);
    await user.click(screen.getByRole("button", { name: "完成删除" }));

    // 列表空了就不能再往任何成员跳，否则会在 /app 与失效 id 之间来回重定向
    await waitFor(() => expect(screen.getByRole("button", { name: "创建第一个档案" })).toBeTruthy());
    expect(pathText()).toBe("/app");
  });

  it("keeps the current URL after deleting another member", async () => {
    const user = userEvent.setup();
    renderShell("/app/members/member-a");

    await user.click(screen.getByRole("button", { name: "删除爸爸" }));
    expect(screen.getByText("正在删除：爸爸")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "完成删除" }));

    expect(pathText()).toBe("/app/members/member-a");
  });

  it("shows the existing empty state for an empty member list at the root", () => {
    setMembers([]);
    renderShell("/app");

    expect(screen.getByRole("button", { name: "创建第一个档案" })).toBeTruthy();
  });

  it("auto-selects the first member when landing on the root", async () => {
    renderShell("/app");

    // 重新登录后进 /app 不该停在空内容区；「第一个」就是侧栏第一行
    await waitFor(() => expect(pathText()).toBe("/app/members/member-a"));
    expect(screen.getByText("active:member-a")).toBeTruthy();
  });

  it("does not auto-select while the member list is still loading", () => {
    vi.mocked(useMembers).mockReturnValue({ data: undefined, isLoading: true } as never);
    renderShell("/app");

    expect(pathText()).toBe("/app");
  });

  it("renders the outlet on the nested documents route instead of the pick-a-member hint", () => {
    // 深层路由（/app/members/:id/documents）必须仍被判定为「选中了成员」，
    // 否则资料页会被替换成占位内容
    renderShell("/app/members/member-a/documents");

    expect(screen.getByText("资料内容")).toBeTruthy();
  });

  it("keeps the member marked active on the nested documents route", () => {
    renderShell("/app/members/member-a/documents");

    expect(screen.getByText("active:member-a")).toBeTruthy();
  });

  it("no longer renders a top toolbar in the content area", () => {
    renderShell("/app/members/member-a");

    // 上传入口下沉到各视图（成员页「最近资料」行、资料页标题行），
    // shell 不再为它占一条 h-16 工具带
    expect(screen.queryByRole("button", { name: "上传资料" })).toBeNull();
  });

  it("does not render a disabled placeholder for the M3 conversation action", () => {
    renderShell("/app/members/member-a");

    // 预留布局但不放假按钮。搜索入口（M3 任务 10）的标题含「会话」二字是正常的；
    // 该断言的意图是：shell 里任何按钮都必须是真实功能，不允许 disabled 占位。
    // （本项目未装 jest-dom，用原生 disabled 属性断言。）
    const buttons = screen.getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect((button as HTMLButtonElement).disabled).toBe(false);
    }
    // 附带守卫（原 /会话/ 断言的意图）：会话入口只属于成员视图，shell 层不得回归出
    // 一个「新建会话」按钮——它拿不到当前会话上下文。
    expect(screen.queryByRole("button", { name: /新建会话/ })).toBeNull();
  });
});

describe("AppShell 搜索入口", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useMe).mockReturnValue({ data: { user: { email: "owner@example.com" } } } as never);
    vi.mocked(useLogout).mockReturnValue({ mutate: vi.fn() } as never);
    setMembers([memberA, memberB]);
  });

  it("展开态在 header 里提供搜索图标入口", () => {
    renderShell("/app/members/member-a");

    expect(screen.getByRole("button", { name: "搜索" })).toBeTruthy();
  });

  it("展开态不再有搜索框样入口，且 header 内搜索图标排在收起按钮之前", () => {
    renderShell("/app/members/member-a");

    // 旧的搜索框样按钮（整行、带「搜索档案 / 会话 / 资料」文案）必须彻底消失
    expect(screen.queryByRole("button", { name: "搜索档案 / 会话 / 资料" })).toBeNull();

    const search = screen.getByRole("button", { name: "搜索" });
    const collapse = screen.getByRole("button", { name: "收起侧栏" });
    // 两者同属 header 右侧那个 flex 容器，按 DOM 顺序断言完整序列（非空、定长）
    expect(search.parentElement).toBe(collapse.parentElement);
    const labels = Array.from(search.parentElement!.querySelectorAll("button")).map((button) =>
      button.getAttribute("aria-label")
    );
    expect(labels).toEqual(["搜索", "收起侧栏"]);
    // 冗余但方向明确：收起按钮在搜索按钮之后
    expect(
      search.compareDocumentPosition(collapse) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("收起态图标轨顺序为 展开 / 新建档案 / 档案菜单 / 搜索（搜索在最下面）", async () => {
    const user = userEvent.setup();
    renderShell("/app/members/member-a");
    await user.click(screen.getByRole("button", { name: "收起侧栏" }));

    // 四个图标同一父容器；先钉住同父，避免「搜索被挪进别的容器」却因顺序碰巧对而漏过。
    // Radix 的 TooltipContent / PopoverContent 走 portal 渲染到 body，不会混进这次 query。
    const header = screen.getByRole("button", { name: "展开侧栏" }).parentElement!;
    const labels = Array.from(header.querySelectorAll("button")).map((button) =>
      button.getAttribute("aria-label")
    );
    expect(labels).toEqual(["展开侧栏", "新建档案", "打开档案菜单", "搜索"]);
    expect(screen.getByRole("button", { name: "搜索" }).parentElement).toBe(header);
  });

  it("折叠态 hover 搜索图标后出现名称气泡", async () => {
    const user = userEvent.setup();
    renderShell("/app/members/member-a");

    await user.click(screen.getByRole("button", { name: "收起侧栏" }));
    // 未 hover 时不该有任何气泡
    expect(screen.queryByRole("tooltip")).toBeNull();

    await user.hover(screen.getByRole("button", { name: "搜索" }));

    const tip = await screen.findByRole("tooltip", {}, { timeout: 3000 });
    expect(tip.textContent).toBe("搜索");
    // 气泡只是视觉增强，不得顶掉按钮自己的无障碍名
    expect(screen.getByRole("button", { name: "搜索" })).toBeTruthy();
  });

  it("底部账户菜单默认收起退出登录，展开后点击触发登出", async () => {
    const user = userEvent.setup();
    const mutate = vi.fn();
    vi.mocked(useLogout).mockReturnValue({ mutate } as never);
    renderShell("/app/members/member-a");

    const trigger = screen.getByRole("button", { name: "账户菜单" });
    // 头像首字母 + 完整 email 都在触发器里
    expect(trigger.textContent).toBe("Oowner@example.com");
    // 防回退：退出登录收进菜单后，默认不能直接出现在侧栏上
    expect(screen.queryByText("退出登录")).toBeNull();

    await user.click(trigger);
    const item = await screen.findByRole("menuitem", { name: "退出登录" });
    await user.click(item);

    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it("搜索结果点击会话子项后导航到成员作用域深路由并关闭弹层", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (path: unknown) => {
        if (String(path).startsWith("/api/search")) {
          return new Response(
            JSON.stringify({
              members: [],
              conversations: [
                { id: "conv-1", member_id: "member-a", member_name: "妈妈", title: "血糖咨询" },
              ],
              documents: [],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      })
    );

    const user = userEvent.setup({ delay: null });
    renderShell("/app");

    await user.click(screen.getByRole("button", { name: "搜索" }));
    const input = await screen.findByLabelText("搜索档案、会话、资料");
    await user.type(input, "血糖");
    await waitFor(() => expect(screen.getByRole("button", { name: /血糖咨询/ })).toBeTruthy());

    await user.click(screen.getByRole("button", { name: /血糖咨询/ }));

    await waitFor(() => expect(pathText()).toBe("/app/members/member-a/conversations/conv-1"));
    expect(screen.queryByLabelText("搜索档案、会话、资料")).toBeNull();
  });
});
