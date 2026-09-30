import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary, MemberSummary } from "@medory/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CollapsedMemberMenu } from "./CollapsedMemberMenu";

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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function LocationProbe() {
  return <output aria-label="当前路由">{useLocation().pathname}</output>;
}

// MemberRow 现在按需拉会话列表（useConversations → useQuery），渲染必须包
// QueryClientProvider；fetch 默认 stub 成空列表，会话用例的 beforeEach 再覆盖。
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify([]), { status: 200 }))
  );
});

function renderMenu({
  values = members,
  onEdit = vi.fn(),
  onDelete = vi.fn(),
  route = "/app/members/member-a",
}: {
  values?: MemberSummary[];
  onEdit?: ReturnType<typeof vi.fn>;
  onDelete?: ReturnType<typeof vi.fn>;
  route?: string;
} = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    // trigger 现在带 Radix Tooltip（生产里 Provider 由 AppShell 挂），缺 Provider 会抛错
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter
          initialEntries={[route]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <CollapsedMemberMenu
            members={values}
            activeMemberId="member-a"
            onEdit={onEdit}
            onDelete={onDelete}
          />
          <LocationProbe />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );

  return { onEdit, onDelete };
}

describe("CollapsedMemberMenu", () => {
  it("opens a health record menu with every member and marks the active row", async () => {
    const user = userEvent.setup();
    renderMenu();

    const trigger = screen.getByRole("button", { name: "打开档案菜单" });
    expect(trigger).toBeDefined();
    await user.click(trigger);

    expect(screen.getByText("健康档案")).toBeDefined();
    expect(screen.getByRole("link", { name: "妈妈" })).toBeDefined();
    expect(screen.getByRole("link", { name: "爸爸" })).toBeDefined();
    // 选中态与 hover 同色（bg-black/5）；hover 的类名带 `hover:` 前缀，
    // 所以「选中」和「仅可 hover」在 class 列表里仍然可区分。
    const activeRow = screen.getByRole("link", { name: "妈妈" }).className.split(" ");
    expect(activeRow).toContain("bg-black/5");
    expect(screen.getByRole("link", { name: "爸爸" }).className.split(" ")).not.toContain(
      "bg-black/5"
    );
  });

  it("站在资料子路由上时只高亮子项，父成员行恢复普通样式", async () => {
    const user = userEvent.setup();
    // 妈妈有 1 份资料 ⇒ 会渲染出「健康资料」子项；路由停在该子项上
    const withDocs: MemberSummary[] = [{ ...members[0], document_count: 1 }, members[1]];
    renderMenu({ values: withDocs, route: "/app/members/member-a/documents" });

    await user.click(screen.getByRole("button", { name: "打开档案菜单" }));

    const child = screen.getByRole("link", { name: /健康资料/ });
    expect(child.className.split(" ")).toContain("bg-black/5");
    // 父行此时不该同时是选中态，否则看不出选的是哪一层
    expect(screen.getByRole("link", { name: "妈妈" }).className.split(" ")).not.toContain(
      "bg-black/5"
    );
  });

  it("trigger 用 Users 图标（而不是 FolderHeart）", () => {
    renderMenu();

    const trigger = screen.getByRole("button", { name: "打开档案菜单" });
    // lucide-react 给每个图标 svg 打 `lucide lucide-<kebab 名>`：Users → lucide-users，
    // FolderHeart → lucide-folder-heart。断言 svg 存在再比对类名，避免空集合真空通过。
    const icons = trigger.querySelectorAll("svg");
    expect(icons).toHaveLength(1);
    const iconClass = icons[0].getAttribute("class") ?? "";
    expect(iconClass.split(" ")).toContain("lucide-users");
    expect(iconClass).not.toContain("lucide-folder-heart");
  });

  it("navigates to another member and closes the popover", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.click(screen.getByRole("button", { name: "打开档案菜单" }));
    await user.click(screen.getByRole("link", { name: "爸爸" }));

    expect(screen.getByLabelText("当前路由").textContent).toBe("/app/members/member-b");
    expect(screen.queryByText("健康档案")).toBeNull();
  });

  it("shows an empty message when no records exist", async () => {
    const user = userEvent.setup();
    renderMenu({ values: [] });

    await user.click(screen.getByRole("button", { name: "打开档案菜单" }));

    expect(screen.getByText("暂无健康档案")).toBeDefined();
  });

  it("closes the popover before forwarding edit", async () => {
    const user = userEvent.setup();
    const { onEdit } = renderMenu();

    await user.click(screen.getByRole("button", { name: "打开档案菜单" }));
    await user.click(screen.getByRole("button", { name: "管理 妈妈" }));
    await user.click(screen.getByRole("menuitem", { name: "编辑" }));

    expect(onEdit).toHaveBeenCalledWith(members[0]);
    expect(screen.queryByText("健康档案")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "打开档案菜单" }),
    );
  });

  it("closes the popover before forwarding delete without navigating", async () => {
    const user = userEvent.setup();
    const { onDelete } = renderMenu();

    await user.click(screen.getByRole("button", { name: "打开档案菜单" }));
    await user.click(screen.getByRole("button", { name: "管理 爸爸" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));

    expect(onDelete).toHaveBeenCalledWith(members[1]);
    expect(screen.queryByText("健康档案")).toBeNull();
    expect(screen.getByLabelText("当前路由").textContent).toBe("/app/members/member-a");
  });
});

describe("CollapsedMemberMenu 健康资料入口", () => {
  it("count 为 0 的成员在收起菜单里也不显示健康资料", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.click(screen.getByRole("button", { name: "打开档案菜单" }));

    expect(screen.queryByText("健康资料")).toBeNull();
  });

  it("count > 0 的成员在收起菜单里可展开健康资料入口", async () => {
    const user = userEvent.setup();
    renderMenu({ values: [{ ...members[0], document_count: 2 }] });

    await user.click(screen.getByRole("button", { name: "打开档案菜单" }));
    await user.click(screen.getByRole("button", { name: "展开 妈妈 的二级目录" }));

    const link = screen.getByRole("link", { name: /健康资料/ });
    expect(link.getAttribute("href")).toBe("/app/members/member-a/documents");
  });
});

describe("CollapsedMemberMenu 咨询会话子路径", () => {
  const convList: ConversationSummary[] = [
    {
      id: "conv-a",
      member_id: "member-a",
      title: "血糖咨询",
      created_at: 1,
      updated_at: 2,
      message_count: 4,
    },
  ];

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(convList), { status: 200 }))
    );
  });

  it("count > 0 的成员在收起菜单里可展开会话子项，点击导航到深路由并关闭弹层", async () => {
    const user = userEvent.setup();
    renderMenu({ values: [{ ...members[0], conversation_count: 1 }] });

    await user.click(screen.getByRole("button", { name: "打开档案菜单" }));
    await user.click(screen.getByRole("button", { name: "展开 妈妈 的二级目录" }));
    await waitFor(() => expect(screen.getByRole("link", { name: "血糖咨询" })).toBeTruthy());

    await user.click(screen.getByRole("link", { name: "血糖咨询" }));

    expect(screen.getByLabelText("当前路由").textContent).toBe(
      "/app/members/member-a/conversations/conv-a"
    );
    expect(screen.queryByText("健康档案")).toBeNull();
  });

  it("会话数为 0 的成员在收起菜单里不出现任何会话项", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.click(screen.getByRole("button", { name: "打开档案菜单" }));

    expect(screen.queryByText("咨询会话")).toBeNull();
    expect(screen.queryByRole("link", { name: "血糖咨询" })).toBeNull();
  });
});
