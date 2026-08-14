import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemberSummary } from "@medory/shared";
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

function renderRows(onEdit = vi.fn(), onDelete = vi.fn()) {
  render(
    <MemoryRouter initialEntries={["/members/member-a"]}>
      <MemberRow member={members[0]} active onEdit={onEdit} onDelete={onDelete} />
      <MemberRow member={members[1]} active={false} onEdit={onEdit} onDelete={onDelete} />
      <LocationProbe />
    </MemoryRouter>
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
    expect(screen.getByLabelText("当前路由").textContent).toBe("/members/member-a");
  });

  it("deletes the selected inactive member without navigating to it", async () => {
    const user = userEvent.setup();
    const { onDelete } = renderRows();

    await user.click(screen.getByRole("button", { name: "管理 爸爸" }));
    expect(screen.getByLabelText("当前路由").textContent).toBe("/members/member-a");
    await user.click(screen.getByRole("menuitem", { name: "删除" }));

    expect(onDelete).toHaveBeenCalledWith(members[1]);
    expect(screen.getByLabelText("当前路由").textContent).toBe("/members/member-a");
  });
});
