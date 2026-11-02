import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemberDetail } from "@medory/shared";
import { UploadProvider } from "@/features/documents/UploadProvider";
import { documentsQueryKey } from "@/features/documents/useDocuments";
import { uploadFile } from "@/features/documents/uploadFile";
import { MemberView } from "./MemberView";
import { MemberDocumentsView } from "./MemberDocumentsView";

vi.mock("@/features/documents/uploadFile", () => ({ uploadFile: vi.fn() }));

const member: MemberDetail = {
  id: "member-1",
  name: "测试成员",
  gender: null,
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
};

let queryClient: QueryClient;

function renderEmptyView(path: string) {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  // 只提供服务端初始数据；页面、Dropzone、Provider 和队列均使用生产实现。
  queryClient.setQueryData(["member", member.id], member);
  queryClient.setQueryData(documentsQueryKey(member.id), []);
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <UploadProvider memberId={member.id}>
          <Routes>
            <Route path="/app/members/:memberId" element={<MemberView />} />
            <Route path="/app/members/:memberId/documents" element={<MemberDocumentsView />} />
          </Routes>
        </UploadProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.mocked(uploadFile).mockReset();
  vi.mocked(uploadFile).mockImplementation((_memberId, _file, onProgress) => {
    onProgress("uploading", 37);
    // 停在上传中，不能让瞬时成功掩盖「有上传但看不到弹窗/进度」的缺陷。
    return new Promise(() => {});
  });
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
});

describe.each([
  ["成员档案页", "/app/members/member-1"],
  ["健康资料页", "/app/members/member-1/documents"],
])("%s 的空资料首次上传", (_name, path) => {
  it.each(["选择", "拖入"])("%s 文件后自动打开同一个上传弹窗并显示在途进度", async (entry) => {
    const user = userEvent.setup();
    renderEmptyView(path);
    expect(screen.queryByRole("dialog")).toBeNull();
    const file = new File(["first"], "first.jpg", { type: "image/jpeg" });

    if (entry === "选择") {
      await user.upload(screen.getByLabelText("选择医疗资料文件"), file);
    } else {
      fireEvent.drop(screen.getByTestId("upload-dropzone"), { dataTransfer: { files: [file] } });
    }

    const dialog = await screen.findByRole("dialog", { name: "上传医疗资料" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(within(dialog).getByText("first.jpg")).toBeTruthy();
    expect(within(dialog).getByText("上传中")).toBeTruthy();
    expect(within(dialog).getByRole("progressbar", { name: "first.jpg 上传进度" }).getAttribute("aria-valuenow")).toBe("37");
    expect(within(dialog).getByTestId("upload-queue-summary").textContent).toBe("共 1 份 · 上传中 1");
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(uploadFile).toHaveBeenCalledWith(member.id, file, expect.any(Function));

    // 自动打开后仍走既有在途关闭守卫，不能被 Radix 的关闭事件立即收起。
    await user.click(within(dialog).getByRole("button", { name: "关闭" }));
    expect(screen.getByRole("dialog", { name: "上传医疗资料" })).toBe(dialog);

    // 继续从弹窗内选文件：保留第一份在途项，不重复创建队列或重复提交。
    const second = new File(["second"], "second.jpg", { type: "image/jpeg" });
    await user.upload(within(dialog).getByLabelText("选择医疗资料文件"), second);
    expect(within(dialog).getAllByRole("progressbar")).toHaveLength(2);
    expect(within(dialog).getByTestId("upload-queue-summary").textContent).toBe("共 2 份 · 上传中 2");
    expect(uploadFile).toHaveBeenCalledTimes(2);
    expect(uploadFile).toHaveBeenLastCalledWith(member.id, second, expect.any(Function));
  });

  it("没有选中文件或文件被预筛拒绝时不打开弹窗、不开始上传", async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderEmptyView(path);
    const input = screen.getByLabelText("选择医疗资料文件");

    await user.upload(input, []);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(uploadFile).not.toHaveBeenCalled();

    await user.upload(input, new File(["text"], "invalid.txt", { type: "text/plain" }));
    expect(screen.getByRole("alert").textContent).toContain("不支持的文件类型");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(uploadFile).not.toHaveBeenCalled();
  });
});
