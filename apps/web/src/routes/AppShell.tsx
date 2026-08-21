import { useEffect, useState } from "react";
import { Outlet, useMatch, useNavigate, useParams } from "react-router-dom";
import { PanelLeftClose, PanelLeft, Plus, LogOut, Upload } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useMe, useLogout } from "@/features/auth/useAuth";
import { useMembers } from "@/features/members/useMembers";
import { MemberTree } from "@/features/members/MemberTree";
import { CollapsedMemberMenu } from "@/features/members/CollapsedMemberMenu";
import { MemberFormDialog } from "@/features/members/MemberFormDialog";
import { DeleteMemberDialog } from "@/features/members/DeleteMemberDialog";
import { UploadProvider, useUpload } from "@/features/documents/UploadProvider";
import { EmptyState } from "./EmptyState";

/**
 * 内容区顶部固定工具带。右侧只放「上传资料」——它打开 UploadProvider 里那唯一一个
 * 上传对话框，不复制第二套队列状态。M3 的「新建会话」将来放在同一行左侧，
 * 现在预留 gap 而不放 disabled 假按钮。
 */
function MemberToolbar() {
  const upload = useUpload();
  return (
    <div className="flex h-16 shrink-0 items-center justify-end gap-3 border-b border-black/10 bg-canvas/80 px-8 backdrop-blur">
      <Button size="sm" onClick={upload.openUploadDialog}>
        <Upload className="mr-2 h-4 w-4" aria-hidden />
        上传资料
      </Button>
    </div>
  );
}

export function AppShell() {
  const { data: me } = useMe();
  const logout = useLogout();
  const { data: members = [], isLoading } = useMembers();
  const params = useParams();
  // end:false —— 深层路由（/members/:id/documents）也必须解析出 memberId，
  // 否则内容区会退回「从左侧选择一个档案」。useParams 在本层已能拿到，
  // 但保留这条兜底时必须同样匹配深层路径，不能留一条静默失效的分支。
  const memberMatch = useMatch({ path: "/members/:memberId", end: false });
  const memberId = params.memberId ?? memberMatch?.params.memberId;
  const navigate = useNavigate();
  // 窄屏（<md 768px）默认收起：固定 w-64 的侧栏在手机上会把内容挤到 ~130px，
  // 状态徽章溢出卡片、标题逐字换行。收起为 w-14 图标栏后内容区可用，
  // 且折叠态「打开档案菜单」弹层仍可进入任一成员的健康资料。
  const [collapsed, setCollapsed] = useState(() => typeof window !== "undefined" && window.innerWidth < 768);
  // 旋转/缩放进入窄屏时自动收起；不在变宽时强制展开，尊重用户在桌面的手动选择。
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 768) setCollapsed(true);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<MemberSummary | null>(null);
  const [deletingMember, setDeletingMember] = useState<MemberSummary | null>(null);

  function handleDeleted(deletedMemberId: string) {
    if (deletedMemberId === memberId) navigate("/");
    setDeletingMember(null);
  }

  return (
    <div className="flex min-h-screen bg-canvas">
      {/* 左栏：House Green 深色带，可收起 */}
      <aside
        className={cn(
          "flex flex-col bg-house text-white transition-all duration-200",
          collapsed ? "w-14" : "w-64",
        )}
      >
        <div
          className={cn(
            "flex px-3 py-4",
            collapsed ? "flex-col items-center gap-2" : "items-center justify-between",
          )}
        >
          {!collapsed && <span className="text-lg font-bold">Medory</span>}
          <button
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            className="flex h-10 w-10 items-center justify-center rounded-lg text-white/75 transition-colors hover:bg-white/10 hover:text-white"
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          >
            {collapsed ? (
              <PanelLeft className="h-5 w-5" />
            ) : (
              <PanelLeftClose className="h-5 w-5" />
            )}
          </button>
          {collapsed && (
            <>
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="flex h-10 w-10 items-center justify-center rounded-lg text-white/75 transition-colors hover:bg-white/10 hover:text-white"
                aria-label="新建档案"
              >
                <Plus className="h-5 w-5" />
              </button>
              <CollapsedMemberMenu
                members={members}
                activeMemberId={memberId}
                onEdit={setEditingMember}
                onDelete={setDeletingMember}
              />
            </>
          )}
        </div>

        {!collapsed && (
          <>
            <div className="px-3 pb-2">
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="flex w-full items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-sm hover:bg-white/15"
              >
                <Plus className="h-4 w-4" /> 新建档案
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-2">
              {isLoading ? (
                <p className="px-3 py-2 text-sm text-white/50">加载中…</p>
              ) : (
                <MemberTree
                  members={members}
                  activeMemberId={memberId}
                  onEdit={setEditingMember}
                  onDelete={setDeletingMember}
                />
              )}
            </div>
          </>
        )}

        {!collapsed && (
          <div className="border-t border-white/10 px-3 py-3">
            <div className="mb-2 truncate text-xs text-white/60">{me?.user.email}</div>
            <button
              type="button"
              onClick={() => logout.mutate()}
              className="flex items-center gap-2 text-sm text-white/80 hover:text-white"
            >
              <LogOut className="h-4 w-4" /> 退出登录
            </button>
          </div>
        )}
      </aside>

      {/* 右栏：内容区 */}
      <main className="flex flex-1 flex-col overflow-hidden">
        {members.length === 0 && !isLoading ? (
          <EmptyState onCreate={() => setCreateOpen(true)} />
        ) : memberId ? (
          // key={memberId}：切换成员时重建上传队列，避免上一位成员的队列串味
          <UploadProvider key={memberId} memberId={memberId}>
            <MemberToolbar />
            <div className="flex-1 overflow-y-auto">
              <Outlet />
            </div>
          </UploadProvider>
        ) : (
          <div className="grid h-full place-items-center text-ink-soft">从左侧选择一个档案</div>
        )}
      </main>

      <MemberFormDialog mode="create" open={createOpen} onOpenChange={setCreateOpen} />
      {editingMember && (
        <MemberFormDialog
          mode="edit"
          member={editingMember}
          open
          onOpenChange={(open) => !open && setEditingMember(null)}
        />
      )}
      <DeleteMemberDialog
        member={deletingMember}
        open={deletingMember !== null}
        onOpenChange={(open) => !open && setDeletingMember(null)}
        onDeleted={handleDeleted}
      />
    </div>
  );
}
