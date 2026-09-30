import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { FileText, MessageSquare, Search, User } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSearch } from "./useSearch";

/**
 * 搜索入口的弹出面板。防抖方案（约 250ms 输入停顿后自动检索），
 * 不做显式提交——元数据搜索轻且服务端便宜，逐词防抖的检索体验最顺。
 * 侧栏两种形态共用同一个图标按钮，只有弹层展开方向不同：
 * 展开态 header 里向下展开（side="bottom"），收起态图标轨道里向右展开（side="right"）。
 */
export function SearchPopover({ side = "bottom" }: { side?: "bottom" | "right" }) {
  const [open, setOpen] = useState(false);

  const trigger = (
    <button
      type="button"
      aria-label="搜索"
      className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-soft outline-none transition-colors hover:bg-black/5 hover:text-ink focus-visible:bg-black/5 focus-visible:text-ink"
    >
      <Search className="h-5 w-5" aria-hidden />
    </button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {/* side="right" 就是侧栏收起态的图标轨道：那里四个图标竖排、无任何文字标签，
          按 plan 补名称气泡；展开态（bottom）不加，避免与相邻的 Medory 标题抢注意力。 */}
      {side === "right" ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="right">搜索</TooltipContent>
        </Tooltip>
      ) : (
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      )}
      <PopoverContent
        side={side}
        align="start"
        sideOffset={8}
        // 宽度钳制在视口内：390px 窄屏也不横向溢出，Radix 碰撞规避负责贴边平移
        className="w-[min(20rem,calc(100vw-1.5rem))] p-0"
      >
        <SearchPanel onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

// 输入防抖：每次变更重置定时器，停顿 delayMs 后才把值交给查询层。
function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

interface SearchItemProps {
  icon: ReactNode;
  primary: string;
  secondary?: string;
  onSelect: () => void;
}

function SearchItem({ icon, primary, secondary, onSelect }: SearchItemProps) {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-ink transition-colors hover:bg-black/5"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{primary}</span>
        {secondary && <span className="shrink-0 text-xs text-ink-soft">{secondary}</span>}
      </button>
    </li>
  );
}

function SearchPanel({ onNavigate }: { onNavigate: () => void }) {
  const [input, setInput] = useState("");
  const navigate = useNavigate();
  const q = useDebouncedValue(input.trim(), 250);
  const { data, isPending, isError } = useSearch(q === "" ? null : q);

  function go(path: string) {
    onNavigate();
    navigate(path);
  }

  const hasResults = Boolean(
    data && (data.members.length > 0 || data.conversations.length > 0 || data.documents.length > 0)
  );

  return (
    <div className="flex flex-col">
      <div className="border-b border-black/5 p-2">
        <input
          type="search"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="搜索档案、会话、资料…"
          aria-label="搜索档案、会话、资料"
          autoFocus
          className="w-full rounded-lg bg-black/5 px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-soft focus:ring-2 focus:ring-accent/40"
        />
      </div>
      {/* 单一滚动容器：结果区自滚，输入行固定；面板本身不出第二条滚动条 */}
      <div className="max-h-80 overflow-y-auto p-2">
        {q === "" ? (
          <p className="px-2 py-3 text-sm text-ink-soft">
            输入关键词，搜索成员档案、会话标题与资料文件名
          </p>
        ) : isPending ? (
          <p className="px-2 py-3 text-sm text-ink-soft">搜索中…</p>
        ) : isError ? (
          <p className="px-2 py-3 text-sm text-danger">搜索失败，请稍后重试</p>
        ) : !data || !hasResults ? (
          <p className="px-2 py-3 text-sm text-ink-soft">未找到匹配结果</p>
        ) : (
          <>
            {data.members.length > 0 && (
              <section className="mb-1">
                <h3 className="px-2 pb-1 pt-2 text-xs font-semibold text-ink-soft">档案</h3>
                <ul>
                  {data.members.map((m) => (
                    <SearchItem
                      key={m.id}
                      icon={<User className="h-4 w-4 shrink-0 text-house" aria-hidden />}
                      primary={m.name}
                      onSelect={() => go(`/app/members/${m.id}`)}
                    />
                  ))}
                </ul>
              </section>
            )}
            {data.conversations.length > 0 && (
              <section className="mb-1">
                <h3 className="px-2 pb-1 pt-2 text-xs font-semibold text-ink-soft">会话</h3>
                <ul>
                  {data.conversations.map((conv) => (
                    <SearchItem
                      key={conv.id}
                      icon={
                        <MessageSquare className="h-4 w-4 shrink-0 text-house" aria-hidden />
                      }
                      primary={conv.title}
                      secondary={conv.member_name}
                      onSelect={() =>
                        go(`/app/members/${conv.member_id}/conversations/${conv.id}`)
                      }
                    />
                  ))}
                </ul>
              </section>
            )}
            {data.documents.length > 0 && (
              <section>
                <h3 className="px-2 pb-1 pt-2 text-xs font-semibold text-ink-soft">资料</h3>
                <ul>
                  {data.documents.map((doc) => (
                    <SearchItem
                      key={doc.id}
                      icon={<FileText className="h-4 w-4 shrink-0 text-house" aria-hidden />}
                      primary={doc.file_name}
                      secondary={doc.member_name}
                      onSelect={() => go(`/app/members/${doc.member_id}/documents`)}
                    />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
