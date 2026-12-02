import { useEffect, useState } from "react";
import { Outlet, useMatch, useNavigate, useParams } from "react-router-dom";
import { PanelLeftClose, PanelLeft, Plus, LogOut } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useMe, useLogout } from "@/features/auth/useAuth";
import { useMembers } from "@/features/members/useMembers";
import { MemberTree } from "@/features/members/MemberTree";
import { CollapsedMemberMenu } from "@/features/members/CollapsedMemberMenu";
import { MemberFormDialog } from "@/features/members/MemberFormDialog";
import { DeleteMemberDialog } from "@/features/members/DeleteMemberDialog";
import { UploadProvider } from "@/features/documents/UploadProvider";
import { ChatStreamProvider } from "@/features/chat/ChatStreamProvider";
import { SearchPopover } from "@/features/search/SearchPopover";
import { EmptyState } from "./EmptyState";

// 内容区不再有顶部工具带：上传入口由各视图自己就近提供（成员页「最近资料」行、
// 资料页标题行、空列表时的 Dropzone），全部复用 UploadProvider 里那唯一一个对话框。
// M3 的「新建会话」按同样方式就近放置，不为它保留一条空工具带。

// 侧栏图标按钮：浅底上用 ink-soft 常态 + black/5 hover，不动浏览器默认焦点环。
const SIDEBAR_ICON_BUTTON =
  "flex h-10 w-10 items-center justify-center rounded-lg text-ink-soft transition-colors hover:bg-black/5 hover:text-ink";

export function AppShell() {
  const { data: me } = useMe();
  const logout = useLogout();
  const { data: members = [], isLoading } = useMembers();
  const params = useParams();
  // end:false —— 深层路由（/app/members/:id/documents）也必须解析出 memberId，
  // 否则内容区会被判定为「没选中成员」而换成过渡占位。useParams 在本层已能拿到，
  // 但保留这条兜底时必须同样匹配深层路径，不能留一条静默失效的分支。
  const memberMatch = useMatch({ path: "/app/members/:memberId", end: false });
  const memberId = params.memberId ?? memberMatch?.params.memberId;
  const navigate = useNavigate();
  // 窄屏（<md 768px）默认收起：固定 280px 的侧栏在手机上会把内容挤到 ~110px，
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

  // 已有档案但 URL 没落到任何成员时（重新登录后进 /app、删掉当前成员后退回 /app），
  // 自动选中列表第一个。firstMemberId 取自渲染侧栏的同一份 members，
  // 所以「第一个」与用户看到的第一行一致。replace 避免在历史里堆一层空白 /app，
  // 否则按返回会被弹回空页再被重定向。
  const firstMemberId = members[0]?.id;
  useEffect(() => {
    if (memberId || isLoading || !firstMemberId) return;
    navigate(`/app/members/${firstMemberId}`, { replace: true });
  }, [memberId, isLoading, firstMemberId, navigate]);

  const [createOpen, setCreateOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<MemberSummary | null>(null);
  const [deletingMember, setDeletingMember] = useState<MemberSummary | null>(null);

  // 头像首字母：email 首字符大写。me 尚未加载或 email 为空串时回退 "?"，
  // 保证圆点里始终有字符（空圆点看起来像加载失败）。
  const avatarInitial = (me?.user.email ?? "").charAt(0).toUpperCase() || "?";

  function handleDeleted(deletedMemberId: string) {
    if (deletedMemberId === memberId) navigate("/app");
    setDeletingMember(null);
  }

  return (
    // TooltipProvider 只包一次：折叠态的四个图标按钮共用它的延迟/跳延迟状态。
    // 300ms 是「移到图标上停一下才出气泡」的手感，快速扫过侧栏时不会连闪四个。
    <TooltipProvider delayDuration={300}>
      {/* h-dvh + overflow-hidden：整页不再由 body 滚动，左右两栏各自持有滚动条，
          右侧内容滚动时左侧目录保持不动。dvh 而非 vh，避免移动端浏览器工具栏
          收起/展开时底部（账户菜单一行）被顶出可视区且无法滚到。 */}
      <div className="flex h-dvh overflow-hidden bg-canvas">
        {/* 左栏：与内容区同底的浅色带，靠右侧浅灰分割线区分，可收起 */}
        <aside
          className={cn(
            "flex shrink-0 flex-col border-r border-black/10 bg-canvas transition-all duration-200",
            // 展开态 280px（不是 Tailwind 的整档）：会话标题在树里最长、最先被
            // truncate 掉，256px 下中文只放得下 ~11 字，280px 多出 1–2 个字。
            collapsed ? "w-14" : "w-[280px]",
          )}
        >
          <div
            className={cn(
              "flex px-3 py-4",
              collapsed ? "flex-col items-center gap-2" : "items-center justify-between",
            )}
          >
            {collapsed ? (
              <>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => setCollapsed(false)}
                      className={SIDEBAR_ICON_BUTTON}
                      aria-label="展开侧栏"
                    >
                      <PanelLeft className="h-5 w-5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="right">展开侧栏</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => setCreateOpen(true)}
                      className={SIDEBAR_ICON_BUTTON}
                      aria-label="新建档案"
                    >
                      <Plus className="h-5 w-5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="right">新建档案</TooltipContent>
                </Tooltip>
                <CollapsedMemberMenu
                  members={members}
                  activeMemberId={memberId}
                  onEdit={setEditingMember}
                  onDelete={setDeletingMember}
                />
                {/* 搜索是次级入口，收起时沉到图标轨最下面；主入口（展开 / 新建档案 /
                    档案菜单）保持在上。弹层内容与展开态共用同一个 SearchPanel，
                    只有展开方向不同（side="right"）。 */}
                <SearchPopover side="right" />
              </>
            ) : (
              <>
                <span className="text-lg font-bold text-ink">Medory</span>
                {/* 搜索排在收起之前：收起按钮固定贴边，搜索图标才是常用入口 */}
                <div className="flex items-center gap-1">
                  <SearchPopover side="bottom" />
                  <button
                    type="button"
                    onClick={() => setCollapsed(true)}
                    className={SIDEBAR_ICON_BUTTON}
                    aria-label="收起侧栏"
                  >
                    <PanelLeftClose className="h-5 w-5" />
                  </button>
                </div>
              </>
            )}
          </div>

          {collapsed ? (
            // 收起态没有成员树可撑高，需要一个 flex-1 占位把底部账户区继续压在
            // 侧栏最下方——否则头像会跟着图标轨道上移，收起时整块跳一次位置。
            <div className="min-h-0 flex-1" aria-hidden />
          ) : (
            <>
              {/* 这一块只剩「新建档案」：搜索已上移到 header 的图标位。
                  样式走共享 <Button variant="outline">：justify-center / rounded-pill /
                  whitespace-nowrap / gap-2 / 图标尺寸全部由 Button base 提供，调用点
                  不再重复声明（重复写 mr-2、h-4 w-4 是本仓已知反模式）。
                  展开动画顺畅性（这一整块是 collapsed 的条件渲染，展开首帧就整块挂载）：
                  ① wrapper 的 overflow-hidden + 按钮的 whitespace-nowrap —— 侧栏宽度做
                     56→280 的过渡，按钮 w-full 会在窄帧里被挤，若不禁止换行「新建档案」
                     会先卷成两行再抖开；
                  ② delay-75 fill-mode-both —— 淡入推迟到宽度过渡接近完成后再发生，
                     fill-mode-both 让延迟期间保持 opacity 0，于是那段挤压/裁剪的中间态
                     全程不可见，只看到成形后的按钮平滑淡入。
                  hover 由 outline variant 接管为 hover:bg-accent hover:text-white，
                  取代原来手写的 hover:bg-brand——属预期替换，不是回归。 */}
              <div className="animate-in fade-in fill-mode-both overflow-hidden px-3 pb-2 delay-75 duration-75">
                {/* size="sm"：与同批的「新建会话」「上传资料」统一 36px（Button 的 sm
                    = h-9）。缺省 size 是 h-10（40px），会比那两处高 4px。 */}
                <Button variant="outline" size="sm" className="w-full" onClick={() => setCreateOpen(true)}>
                  <Plus aria-hidden /> 新建档案
                </Button>
              </div>
              {/* px-3 与上面的「新建档案」块同一档左右留白（12px），成员树不再比它窄一档 */}
              <div className="min-h-0 flex-1 animate-in overflow-y-auto px-3 fade-in duration-200">
                {isLoading ? (
                  <p className="px-3 py-2 text-sm text-ink-soft">加载中…</p>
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

          {/* 底部账户区两态都在：收起时只留头像（点开同一个菜单），否则侧栏一收起
              就没有退出登录的入口，必须先展开才能退出。
              px-3 两态一致、且不加 justify-center：头像左边缘因此恒为 12+4=16px，
              侧栏宽度做 200ms 过渡的整个过程里它一动不动。居中会让位置随容器宽度
              变化而漂移，正是「收起时头像跳一下」的来源。 */}
          <div className="shrink-0 border-t border-black/10 px-3 py-3">
            {/* 头像 + 完整 email 整行即菜单触发器；退出登录收进菜单，
                避免一条高频误触的按钮长期贴在侧栏底部。 */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="账户菜单"
                  className={cn(
                    // p-1 两态相同，配合外层固定的 px-3 让头像位置在收起/展开过程中不动。
                    // 收起态不给 w-full：56px 宽的侧栏里一个 w-full 按钮会把 hover 底色
                    // 铺满整条，视觉上比头像本身重得多。
                    "flex items-center gap-2 rounded-lg p-1 text-left outline-none transition-colors hover:bg-black/5 focus-visible:bg-black/5",
                    !collapsed && "w-full",
                  )}
                >
                  <span
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-semibold text-white"
                    aria-hidden
                  >
                    {avatarInitial}
                  </span>
                  {!collapsed && (
                    <span className="min-w-0 flex-1 animate-in truncate text-sm text-ink-soft fade-in duration-200">
                      {me?.user.email}
                    </span>
                  )}
                </button>
              </DropdownMenuTrigger>
              {/* 收起态菜单朝右弹（侧栏只有 56px 宽，向下会贴着屏幕边） */}
              <DropdownMenuContent
                align={collapsed ? "end" : "start"}
                side={collapsed ? "right" : "bottom"}
                className="w-52"
              >
                <DropdownMenuItem onSelect={() => logout.mutate()}>
                  <LogOut className="h-4 w-4" /> 退出登录
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </aside>

        {/* 右栏：内容区，自己持有唯一的纵向滚动条。ChatStreamProvider 包在这里、在 key=memberId
            的 UploadProvider 之外：流引擎因此不随切换页面/会话/成员而卸载，会话「正在思考」时
            切走再切回不会被打断。 */}
        <ChatStreamProvider>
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
        </ChatStreamProvider>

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
    </TooltipProvider>
  );
}
