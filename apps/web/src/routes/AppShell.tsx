import { useEffect, useState } from "react";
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
import { UploadProvider } from "@/features/documents/UploadProvider";
import { SearchPopover } from "@/features/search/SearchPopover";
import { EmptyState } from "./EmptyState";

// 内容区不再有顶部工具带：上传入口由各视图自己就近提供（成员页「最近资料」行、
// 资料页标题行、空列表时的 Dropzone），全部复用 UploadProvider 里那唯一一个对话框。
// M3 的「新建会话」按同样方式就近放置，不为它保留一条空工具带。

export function AppShell() {
  const { data: me } = useMe();
  const logout = useLogout();
  const { data: members = [], isLoading } = useMembers();
  const params = useParams();
  // end:false —— 深层路由（/members/:id/documents）也必须解析出 memberId，
  // 否则内容区会被判定为「没选中成员」而换成过渡占位。useParams 在本层已能拿到，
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

  // 已有档案但 URL 没落到任何成员时（重新登录后进 /、删掉当前成员后退回 /），
  // 自动选中列表第一个。firstMemberId 取自渲染侧栏的同一份 members，
  // 所以「第一个」与用户看到的第一行一致。replace 避免在历史里堆一层空白 /，
  // 否则按返回会被弹回空页再被重定向。
  const firstMemberId = members[0]?.id;
  useEffect(() => {
    if (memberId || isLoading || !firstMemberId) return;
    navigate(`/members/${firstMemberId}`, { replace: true });
  }, [memberId, isLoading, firstMemberId, navigate]);

  const [createOpen, setCreateOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<MemberSummary | null>(null);
  const [deletingMember, setDeletingMember] = useState<MemberSummary | null>(null);

  function handleDeleted(deletedMemberId: string) {
    if (deletedMemberId === memberId) navigate("/");
    setDeletingMember(null);
  }

  return (
    // h-dvh + overflow-hidden：整页不再由 body 滚动，左右两栏各自持有滚动条，
    // 右侧内容滚动时左侧目录保持不动。dvh 而非 vh，避免移动端浏览器工具栏
    // 收起/展开时底部（退出登录一行）被顶出可视区且无法滚到。
    <div className="flex h-dvh overflow-hidden bg-canvas">
      {/* 左栏：House Green 深色带，可收起 */}
      <aside
        className={cn(
          "flex shrink-0 flex-col bg-house text-white transition-all duration-200",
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
              {/* 搜索入口在侧栏（内容区不回添工具带）；收起态与展开态共用同一弹层内容 */}
              <SearchPopover variant="icon" />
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
            <div className="space-y-2 px-3 pb-2">
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="flex w-full items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-sm hover:bg-white/15"
              >
                <Plus className="h-4 w-4" /> 新建档案
              </button>
              {/* 搜索框样按钮：与新档案按钮同款底色，弹层向下展开 */}
              <SearchPopover variant="field" />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2">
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
          <div className="shrink-0 border-t border-white/10 px-3 py-3">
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

      {/* 右栏：内容区，自己持有唯一的纵向滚动条 */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {members.length === 0 && !isLoading ? (
          // 空态也放进滚动容器：矮视口下「创建第一个档案」按钮不能被 overflow-hidden 裁掉
          <div className="min-h-0 flex-1 overflow-y-auto">
            <EmptyState onCreate={() => setCreateOpen(true)} />
          </div>
        ) : memberId ? (
          // key={memberId}：切换成员时重建上传队列，避免上一位成员的队列串味
          <UploadProvider key={memberId} memberId={memberId}>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <Outlet />
            </div>
          </UploadProvider>
        ) : (
          // 有档案却没选中只是过渡态：members 还在加载，或上面的自动选中还没生效
          <div className="grid h-full place-items-center text-ink-soft">加载中…</div>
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
