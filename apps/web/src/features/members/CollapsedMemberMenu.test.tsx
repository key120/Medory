import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemberSummary } from "@medory/shared";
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

afterEach(cleanup);

function LocationProbe() {
  return <output aria-label="当前路由">{useLocation().pathname}</output>;
}

function renderMenu({
  values = members,
  onEdit = vi.fn(),
  onDelete = vi.fn(),
}: {
  values?: MemberSummary[];
  onEdit?: ReturnType<typeof vi.fn>;
  onDelete?: ReturnType<typeof vi.fn>;
} = {}) {
  render(
    <MemoryRouter
      initialEntries={["/members/member-a"]}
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
    expect(screen.getByRole("link", { name: "妈妈" }).className.split(" ")).toContain(
      "bg-white/15"
    );
  });

  it("navigates to another member and closes the popover", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.click(screen.getByRole("button", { name: "打开档案菜单" }));
    await user.click(screen.getByRole("link", { name: "爸爸" }));

    expect(screen.getByLabelText("当前路由").textContent).toBe("/members/member-b");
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
    expect(screen.getByLabelText("当前路由").textContent).toBe("/members/member-a");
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
    expect(link.getAttribute("href")).toBe("/members/member-a/documents");
  });
});
