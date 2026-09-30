import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { MemberDetail, MemberSummary } from "@medory/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { MemberFormDialog } from "./MemberFormDialog";

vi.mock("@/lib/api", () => ({
  api: {
    post: vi.fn(),
    patch: vi.fn(),
  },
}));

const memberA: MemberSummary = {
  id: "member-a",
  name: "妈妈",
  gender: "female",
  birth_date: "1965-04-03",
  height_cm: 162,
  weight_kg: 55.5,
  blood_type: "O",
  chronic_conditions: ["高血压", "2型糖尿病"],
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
  birth_date: "1962-08-12",
  height_cm: 175,
  weight_kg: 70,
  blood_type: "A",
  chronic_conditions: [],
  allergies: ["磺胺类"],
  long_term_meds: [],
};

const clients: QueryClient[] = [];

function LocationProbe() {
  return <output aria-label="当前路由">{useLocation().pathname}</output>;
}

function renderDialog(props: ComponentProps<typeof MemberFormDialog>) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);

  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/app/members/member-a"]}>
          <MemberFormDialog {...props} />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

function inputValue(label: string): string {
  return (screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement).value;
}

describe("MemberFormDialog", () => {
  afterEach(() => {
    cleanup();
    clients.splice(0).forEach((client) => client.clear());
  });

  beforeEach(() => {
    vi.mocked(api.post).mockResolvedValue(memberA);
    vi.mocked(api.patch).mockResolvedValue(memberA as MemberDetail);
  });

  it("shows create-mode title and action", () => {
    renderDialog({ mode: "create", open: true, onOpenChange: vi.fn() });

    expect(screen.getByRole("heading", { name: "新建档案" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "创建" })).toBeTruthy();
  });

  it("prefills every field in edit mode", () => {
    renderDialog({ mode: "edit", open: true, onOpenChange: vi.fn(), member: memberA });

    expect(screen.getByRole("heading", { name: "编辑档案" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存" })).toBeTruthy();
    expect(inputValue("档案名称 *")).toBe("妈妈");
    expect(inputValue("性别")).toBe("female");
    expect(inputValue("出生日期")).toBe("1965-04-03");
    expect(inputValue("身高(cm)")).toBe("162");
    expect(inputValue("体重(kg)")).toBe("55.5");
    expect(inputValue("血型")).toBe("O");
    expect(inputValue("慢性病（逗号分隔）")).toBe("高血压，2型糖尿病");
    expect(inputValue("过敏（逗号分隔）")).toBe("青霉素");
    expect(inputValue("长期用药（逗号分隔）")).toBe("二甲双胍");
  });

  it("switches form values when rerendered with another member", async () => {
    const { client, rerender } = renderDialog({
      mode: "edit",
      open: true,
      onOpenChange: vi.fn(),
      member: memberA,
    });

    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/app/members/member-a"]}>
          <MemberFormDialog mode="edit" open onOpenChange={vi.fn()} member={memberB} />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(inputValue("档案名称 *")).toBe("爸爸"));
    expect(inputValue("性别")).toBe("male");
    expect(inputValue("过敏（逗号分隔）")).toBe("磺胺类");
  });

  it("patches the selected member with converted form values", async () => {
    const user = userEvent.setup();
    renderDialog({ mode: "edit", open: true, onOpenChange: vi.fn(), member: memberA });

    const name = screen.getByLabelText("档案名称 *");
    await user.clear(name);
    await user.type(name, " 妈妈新档案 ");
    const allergies = screen.getByLabelText("过敏（逗号分隔）");
    await user.clear(allergies);
    await user.type(allergies, "青霉素、花粉");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith("/api/members/member-a", {
        name: "妈妈新档案",
        gender: "female",
        birth_date: "1965-04-03",
        height_cm: 162,
        weight_kg: 55.5,
        blood_type: "O",
        chronic_conditions: ["高血压", "2型糖尿病"],
        allergies: ["青霉素", "花粉"],
        long_term_meds: ["二甲双胍"],
      }),
    );
  });

  it("clears optional fields and preserves route after a successful edit", async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    const { client } = renderDialog({
      mode: "edit",
      open: true,
      onOpenChange,
      member: memberA,
    });
    const invalidate = vi.spyOn(client, "invalidateQueries");

    for (const label of [
      "出生日期",
      "身高(cm)",
      "体重(kg)",
      "慢性病（逗号分隔）",
      "过敏（逗号分隔）",
      "长期用药（逗号分隔）",
    ]) {
      await user.clear(screen.getByLabelText(label));
    }
    await user.selectOptions(screen.getByLabelText("性别"), "");
    await user.selectOptions(screen.getByLabelText("血型"), "");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith("/api/members/member-a", {
        name: "妈妈",
        gender: null,
        birth_date: null,
        height_cm: null,
        weight_kg: null,
        blood_type: null,
        chronic_conditions: [],
        allergies: [],
        long_term_meds: [],
      }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.getByLabelText("当前路由").textContent).toBe("/app/members/member-a");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["members"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["member", "member-a"] });
  });

  it("keeps edits and shows a retry message after update failure", async () => {
    vi.mocked(api.patch).mockRejectedValueOnce(new Error("network"));
    const user = userEvent.setup();
    renderDialog({ mode: "edit", open: true, onOpenChange: vi.fn(), member: memberA });

    const name = screen.getByLabelText("档案名称 *");
    await user.clear(name);
    await user.type(name, "妈妈的新档案");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByText("保存失败，请重试")).toBeTruthy();
    expect(inputValue("档案名称 *")).toBe("妈妈的新档案");
  });
});
