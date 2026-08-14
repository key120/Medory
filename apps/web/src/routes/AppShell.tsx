import { useState } from "react";
import { Outlet, useMatch, useNavigate, useParams } from "react-router-dom";
import { PanelLeftClose, PanelLeft, Plus, LogOut } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { cn } from "@/lib/utils";
import { useMe, useLogout } from "@/features/auth/useAuth";
import { useMembers } from "@/features/members/useMembers";
import { MemberTree } from "@/features/members/MemberTree";
import { CollapsedMemberMenu } from "@/features/members/CollapsedMemberMenu";
import { MemberFormDialog } from "@/features/members/MemberFormDialog";
import { DeleteMemberDialog } from "@/features/members/DeleteMemberDialog";
import { EmptyState } from "./EmptyState";

export function AppShell() {
  const { data: me } = useMe();
  const logout = useLogout();
  const { data: members = [], isLoading } = useMembers();
  const params = useParams();
  const memberMatch = useMatch("/members/:memberId");
  const memberId = params.memberId ?? memberMatch?.params.memberId;
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);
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
      <main className="flex-1 overflow-y-auto">
        {members.length === 0 && !isLoading ? (
          <EmptyState onCreate={() => setCreateOpen(true)} />
        ) : memberId ? (
          <Outlet />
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
