import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary, MemberSummary } from "@medory/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MemberRow } from "./MemberRow";

const members: MemberSummary[] = [
  {
    id: "member-a",
    name: "妈妈",
    gender: "female",
    birth_date: null,
    height_cm: null,
    weight_kg: null,
    blood_type: null,
    chronic_conditions: [],
    allergies: [],
    long_term_meds: [],
    notes: null,
    created_at: 1,
    updated_at: 1,
    document_count: 0,
    conversation_count: 0,
  },
  {
    id: "member-b",
    name: "爸爸",
    gender: "male",
    birth_date: null,
    height_cm: null,
    weight_kg: null,
    blood_type: null,
    chronic_conditions: [],
    allergies: [],
    long_term_meds: [],
    notes: null,
    created_at: 2,
    updated_at: 2,
    document_count: 0,
    conversation_count: 0,
  },
];

function LocationProbe() {
  return <output aria-label="当前路由">{useLocation().pathname}</output>;
}

afterEach(cleanup);

// MemberRow 现在按需拉会话列表（useConversations → useQuery），渲染必须包 QueryClientProvider；
// fetch 由各 describe 自行 stub。
function withQueryClient(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // 会话项（ConversationRow）内含 Radix Tooltip，生产里 Provider 由 AppShell 挂一次；
  // 单独渲染 MemberRow 时缺 Provider 祖先会直接抛错。delayDuration=0：这里不测延迟手感。
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>
    </QueryClientProvider>
  );
}

function renderRows(onEdit = vi.fn(), onDelete = vi.fn()) {
  render(
    withQueryClient(
      <MemoryRouter initialEntries={["/app/members/member-a"]}>
        <MemberRow member={members[0]} active onEdit={onEdit} onDelete={onDelete} />
        <MemberRow member={members[1]} active={false} onEdit={onEdit} onDelete={onDelete} />
        <LocationProbe />
      </MemoryRouter>
    )
  );

  return { onEdit, onDelete };
}

describe("MemberRow", () => {
  it("hides an inactive member action until hover or focus-within", () => {
    renderRows();

    const classes = screen.getByRole("button", { name: "管理 爸爸" }).className;
    expect(classes).toContain("opacity-0");
    expect(classes).toContain("group-hover:opacity-100");
    expect(classes).toContain("group-focus-within:opacity-100");
  });

  it("keeps the active member action visible", () => {
    renderRows();

    const classes = screen.getByRole("button", { name: "管理 妈妈" }).className;
    expect(classes).toContain("opacity-100");
    expect(classes.split(" ")).not.toContain("opacity-0");
  });

  it("opens the action menu and edits the selected member without navigating", async () => {
    const user = userEvent.setup();
    const { onEdit } = renderRows();

    await user.click(screen.getByRole("button", { name: "管理 妈妈" }));
    await user.click(screen.getByRole("menuitem", { name: "编辑" }));

    expect(onEdit).toHaveBeenCalledWith(members[0]);
    expect(screen.getByLabelText("当前路由").textContent).toBe("/app/members/member-a");
  });

  it("deletes the selected inactive member without navigating to it", async () => {
    const user = userEvent.setup();
    const { onDelete } = renderRows();

    await user.click(screen.getByRole("button", { name: "管理 爸爸" }));
    expect(screen.getByLabelText("当前路由").textContent).toBe("/app/members/member-a");
    await user.click(screen.getByRole("menuitem", { name: "删除" }));

    expect(onDelete).toHaveBeenCalledWith(members[1]);
    expect(screen.getByLabelText("当前路由").textContent).toBe("/app/members/member-a");
  });
});

describe("MemberRow 健康资料二级目录", () => {
  function renderOne(member: MemberSummary, path = "/app/members/member-a") {
    render(
      withQueryClient(
        <MemoryRouter initialEntries={[path]}>
          <MemberRow member={member} active onEdit={vi.fn()} onDelete={vi.fn()} />
          <LocationProbe />
        </MemoryRouter>
      )
    );
  }

  const withDocs: MemberSummary = { ...members[0], document_count: 3 };

  it("document_count 为 0 时不显示健康资料入口", () => {
    renderOne(members[0]);

    expect(screen.queryByRole("button", { name: /展开.*妈妈/ })).toBeNull();
    expect(screen.queryByText("健康资料")).toBeNull();
  });

  it("document_count > 0 时可展开出健康资料入口并显示计数", async () => {
    const user = userEvent.setup();
    renderOne(withDocs);

    await user.click(screen.getByRole("button", { name: "展开 妈妈 的二级目录" }));

    const link = screen.getByRole("link", { name: /健康资料/ });
    expect(link.getAttribute("href")).toBe("/app/members/member-a/documents");
    expect(link.textContent).toContain("3");
  });

  it("点击展开箭头不导航", async () => {
    const user = userEvent.setup();
    renderOne(withDocs, "/app/members/member-b");

    await user.click(screen.getByRole("button", { name: "展开 妈妈 的二级目录" }));

    expect(screen.getByLabelText("当前路由").textContent).toBe("/app/members/member-b");
  });

  it("在资料深路由上默认展开，便于看清当前位置", () => {
    renderOne(withDocs, "/app/members/member-a/documents");

    expect(screen.getByRole("link", { name: /健康资料/ })).toBeTruthy();
  });

  it("成员名仍链接到成员主页而不是资料页", () => {
    renderOne(withDocs);

    expect(screen.getByRole("link", { name: /妈妈/ }).getAttribute("href")).toBe("/app/members/member-a");
  });
});

describe("MemberRow 会话二级项", () => {
  const withConv: MemberSummary = { ...members[0], conversation_count: 2 };
  const withBoth: MemberSummary = { ...members[0], document_count: 3, conversation_count: 2 };

  const convList: ConversationSummary[] = [
    {
      id: "conv-a",
      member_id: "member-a",
      title: "血糖咨询",
      created_at: 1,
      updated_at: 2,
      message_count: 4,
    },
    {
      id: "conv-b",
      member_id: "member-a",
      title: "血压随访",
      created_at: 3,
      updated_at: 4,
      message_count: 2,
    },
  ];

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(convList), { status: 200 }))
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderOne(member: MemberSummary, path = "/app/members/member-a") {
    render(
      withQueryClient(
        <MemoryRouter initialEntries={[path]}>
          <MemberRow member={member} active onEdit={vi.fn()} onDelete={vi.fn()} />
          <LocationProbe />
        </MemoryRouter>
      )
    );
  }

  it("二级目录用 grid 行高过渡：折叠后仍在 DOM（过渡需要内容），但从可访问性树摘除", async () => {
    const user = userEvent.setup();
    renderOne(withBoth, "/app/members/member-a/conversations/conv-a");

    const docs = await screen.findByRole("link", { name: /健康资料/ });
    const wrapper = docs.closest("div[class*='grid-rows-']");
    expect(wrapper?.className).toContain("transition-[grid-template-rows]");
    expect(wrapper?.className).toContain("grid-rows-[1fr]");

    await user.click(screen.getByRole("button", { name: "收起 妈妈 的二级目录" }));

    expect(wrapper?.className).toContain("grid-rows-[0fr]");
    const inner = wrapper?.firstElementChild;
    // 实体链接还在（否则没有东西可以做高度过渡）……
    expect(inner?.querySelector("a")).toBeTruthy();
    // ……但 aria-hidden + inert 让它既不进可访问性树、也接不到 Tab 焦点
    expect(inner?.getAttribute("aria-hidden")).toBe("true");
    expect(inner?.hasAttribute("inert")).toBe(true);
    expect(screen.queryByRole("link", { name: /健康资料/ })).toBeNull();
  });

  it("双击成员行等于点箭头：可展开也可折叠", async () => {
    const user = userEvent.setup();
    renderOne(withConv);
    expect(screen.queryByRole("link", { name: "血糖咨询" })).toBeNull();

    await user.dblClick(screen.getByRole("link", { name: "妈妈" }));
    expect(await screen.findByRole("link", { name: "血糖咨询" })).toBeTruthy();

    await user.dblClick(screen.getByRole("link", { name: "妈妈" }));
    expect(screen.queryByRole("link", { name: "血糖咨询" })).toBeNull();
  });

  it("无子目录的成员双击不产生二级目录", async () => {
    const user = userEvent.setup();
    renderOne(members[0]);

    await user.dblClick(screen.getByRole("link", { name: "妈妈" }));

    expect(screen.queryByRole("link", { name: /健康资料/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /的二级目录/ })).toBeNull();
  });

  it("站在会话深路由上时箭头仍能真正折叠（回归：曾经点了没反应）", async () => {
    const user = userEvent.setup();
    // 深路由 ⇒ 默认展开
    renderOne(withConv, "/app/members/member-a/conversations/conv-a");
    expect(await screen.findByRole("link", { name: "血糖咨询" })).toBeTruthy();

    const toggle = screen.getByRole("button", { name: "收起 妈妈 的二级目录" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await user.click(toggle);

    // 曾经的缺陷：showChildren 把深路由并进条件 ⇒ expanded 置 false 也折不动，
    // 当前正打开着会话的那个成员永远收不起来。
    expect(screen.queryByRole("link", { name: "血糖咨询" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "展开 妈妈 的二级目录" }).getAttribute("aria-expanded")
    ).toBe("false");
  });

  it("选中会话时父成员行不常显「…」按钮（hover 才出现）", () => {
    renderOne(withConv, "/app/members/member-a/conversations/conv-a");

    const manage = screen.getByRole("button", { name: "管理 妈妈" });
    const classes = manage.className.split(" ");
    // 非选中态：默认透明，只靠 group-hover / focus-within 唤出
    expect(classes).toContain("opacity-0");
    expect(classes).toContain("group-hover:opacity-100");
    expect(classes).not.toContain("opacity-100");
  });

  it("站在成员详情页时「…」按钮常显", () => {
    renderOne(withConv, "/app/members/member-a");

    const classes = screen.getByRole("button", { name: "管理 妈妈" }).className.split(" ");
    expect(classes).toContain("opacity-100");
    expect(classes).not.toContain("opacity-0");
  });

  it("conversation_count 为 0 时不渲染任何会话项", () => {
    renderOne(members[0]);

    expect(screen.queryByText("咨询会话")).toBeNull();
    expect(screen.queryByRole("link", { name: "血糖咨询" })).toBeNull();
  });

  it("conversation_count > 0 时可展开出会话子项链接，且不再有「咨询会话」这层目录", async () => {
    const user = userEvent.setup();
    renderOne(withConv);

    await user.click(screen.getByRole("button", { name: "展开 妈妈 的二级目录" }));

    // 分组标题已移除：会话直接作为二级项列出
    expect(screen.queryByText("咨询会话")).toBeNull();
    const links = await waitFor(() => [
      screen.getByRole("link", { name: "血糖咨询" }),
      screen.getByRole("link", { name: "血压随访" }),
    ]);
    expect(links[0].getAttribute("href")).toBe("/app/members/member-a/conversations/conv-a");
    expect(links[1].getAttribute("href")).toBe("/app/members/member-a/conversations/conv-b");
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      "/api/members/member-a/conversations",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("在会话深路由上默认展开并发出会话列表请求", async () => {
    renderOne(withConv, "/app/members/member-a/conversations/conv-a");

    await waitFor(() =>
      expect(screen.getByRole("link", { name: "血糖咨询" }).getAttribute("href")).toBe(
        "/app/members/member-a/conversations/conv-a"
      )
    );
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      "/api/members/member-a/conversations",
      expect.anything()
    );
  });

  it("点击会话子项导航到成员作用域深路由", async () => {
    const user = userEvent.setup();
    renderOne(withConv);

    await user.click(screen.getByRole("button", { name: "展开 妈妈 的二级目录" }));
    await user.click(await screen.findByRole("link", { name: "血糖咨询" }));

    expect(screen.getByLabelText("当前路由").textContent).toBe(
      "/app/members/member-a/conversations/conv-a"
    );
  });

  it("未展开时不请求会话列表（折叠树零额外请求）", async () => {
    renderOne(withConv);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("会话与健康资料同级向右缩进 4px，和健康档案形成视觉层级", async () => {
    const user = userEvent.setup();
    renderOne(withBoth);

    await user.click(screen.getByRole("button", { name: "展开 妈妈 的二级目录" }));

    const docs = screen.getByRole("link", { name: /健康资料/ });
    const conv = await screen.findByRole("link", { name: "血糖咨询" });
    // 二级项必须统一为 ml-8（32px）：相对健康档案成员行明确右移 4px，
    // 也不能让会话与健康资料落在不同层级。
    const indentOf = (el: HTMLElement) =>
      el.className.split(" ").filter((c) => c.startsWith("ml-"));
    expect(indentOf(docs)).toEqual(["ml-8"]);
    expect(indentOf(conv)).toEqual(indentOf(docs));
    // 会话不带图标，但必须留一个与「健康资料」图标等宽的占位，文字左边缘才对齐。
    // jsdom 没有布局引擎，只能按结构断言：占位是首个子元素、与图标同为 h-4 w-4。
    expect(conv.querySelectorAll("svg")).toHaveLength(0);
    expect(docs.querySelectorAll("svg")).toHaveLength(1);
    const spacer = conv.firstElementChild;
    expect(spacer?.getAttribute("aria-hidden")).toBe("true");
    expect(spacer?.className.split(" ")).toEqual(expect.arrayContaining(["h-4", "w-4"]));
    expect(docs.querySelector("svg")?.getAttribute("class")).toContain("h-4 w-4");
  });
});
