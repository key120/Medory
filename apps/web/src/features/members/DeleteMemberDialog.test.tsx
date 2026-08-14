import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MemberSummary } from "@medory/shared";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { DeleteMemberDialog } from "./DeleteMemberDialog";

vi.mock("@/lib/api", () => ({
  api: {
    del: vi.fn(),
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
  chronic_conditions: ["高血压"],
  allergies: ["青霉素"],
  long_term_meds: ["二甲双胍"],
  notes: null,
  document_count: 3,
  conversation_count: 2,
  created_at: 1,
  updated_at: 1,
};

const clients: QueryClient[] = [];

function renderDialog(
  element: ReactNode,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("DeleteMemberDialog", () => {
  afterEach(() => {
    cleanup();
    clients.splice(0).forEach((client) => client.clear());
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.del).mockResolvedValue(undefined);
  });

  it("identifies the member and warns that deletion cannot be undone", () => {
    renderDialog(
      <DeleteMemberDialog
        member={memberA}
        open
        onOpenChange={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "删除健康档案" })).toBeTruthy();
    expect(screen.getByText(/妈妈/)).toBeTruthy();
    expect(screen.getByText(/此操作无法撤销/)).toBeTruthy();
  });

  it("closes without deleting when cancelled", async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderDialog(
      <DeleteMemberDialog
        member={memberA}
        open
        onOpenChange={onOpenChange}
        onDeleted={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "取消" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(api.del).not.toHaveBeenCalled();
  });

  it("deletes the selected member before reporting success and closing", async () => {
    const calls: string[] = [];
    const onDeleted = vi.fn(() => calls.push("deleted"));
    const onOpenChange = vi.fn(() => calls.push("closed"));
    const user = userEvent.setup();
    renderDialog(
      <DeleteMemberDialog
        member={memberA}
        open
        onOpenChange={onOpenChange}
        onDeleted={onDeleted}
      />,
    );

    await user.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(api.del).toHaveBeenCalledWith("/api/members/member-a"));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("member-a"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(calls).toEqual(["deleted", "closed"]);
  });

  it("locks every close path while deletion is pending", async () => {
    const request = deferred<void>();
    vi.mocked(api.del).mockReturnValueOnce(request.promise);
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderDialog(
      <DeleteMemberDialog
        member={memberA}
        open
        onOpenChange={onOpenChange}
        onDeleted={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "确认删除" }));

    const pendingButton = await screen.findByRole("button", { name: "删除中…" });
    expect((pendingButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onOpenChange).not.toHaveBeenCalled();

    request.resolve();
  });

  it("keeps the dialog open and offers retry after deletion fails", async () => {
    vi.mocked(api.del).mockRejectedValueOnce(new Error("network"));
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderDialog(
      <DeleteMemberDialog
        member={memberA}
        open
        onOpenChange={onOpenChange}
        onDeleted={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "确认删除" }));

    expect(await screen.findByText("删除失败，请重试")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
