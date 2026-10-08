import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Calendar, Pencil } from "lucide-react";
import { cn } from "@/lib/utils";

interface EditableMetaProps {
  label: string;
  value: string | null;
  field: "doc_date" | "institution";
  onSave: (field: "doc_date" | "institution", value: string | null) => Promise<void>;
  disabled?: boolean;
}

/**
 * 可编辑的 Meta 组件：查看态显示金色字体 + 悬浮图标，编辑态显示输入框
 */
export function EditableMeta({ label, value, field, onSave, disabled }: EditableMetaProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState(value ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // 进入编辑态时聚焦输入框
  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      // 日期输入框选中全部文本
      if (field === "doc_date") {
        inputRef.current.select();
      }
    }
  }, [isEditing, field]);

  // 外部 value 变化时同步（保存成功后）
  useEffect(() => {
    if (!isEditing) {
      setEditValue(value ?? "");
    }
  }, [value, isEditing]);

  async function handleSave() {
    if (saving) return;

    const trimmed = editValue.trim();

    // 日期格式验证
    if (field === "doc_date" && trimmed && !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      setError("日期格式必须为 YYYY-MM-DD");
      return;
    }

    // 空字符串转 null
    const newValue = trimmed === "" ? null : trimmed;

    // 值未变化，直接退出编辑态
    if (newValue === value) {
      setIsEditing(false);
      setError(null);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onSave(field, newValue);
      setIsEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  function handleCancel() {
    setEditValue(value ?? "");
    setIsEditing(false);
    setError(null);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      handleSave();
    } else if (event.key === "Escape") {
      event.preventDefault();
      handleCancel();
    }
  }

  function handleDoubleClick() {
    if (disabled || saving) return;
    setIsEditing(true);
  }

  function handleIconClick(event: { stopPropagation: () => void }) {
    event.stopPropagation();
    if (disabled || saving) return;
    setIsEditing(true);
  }

  // 编辑态：显示输入框
  if (isEditing) {
    return (
      <>
        <dt className="text-ink-soft">{label}</dt>
        <dd className="min-w-0">
          <div className="flex flex-col gap-1">
            <input
              ref={inputRef}
              type={field === "doc_date" ? "date" : "text"}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onKeyDown={handleKeyDown}
              onBlur={handleSave}
              disabled={saving}
              className={cn(
                "h-8 w-full rounded-md border border-black/15 bg-white px-2 text-sm text-ink",
                "focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent",
                saving && "opacity-50"
              )}
            />
            {error && <p className="text-xs text-danger">{error}</p>}
          </div>
        </dd>
      </>
    );
  }

  // 查看态：金色字体 + 悬浮图标
  return (
    <>
      <dt className="text-ink-soft">{label}</dt>
      <dd className="group min-w-0 flex items-center gap-1">
        <span
          onDoubleClick={handleDoubleClick}
          className={cn(
            "min-w-0 truncate text-amber-600",
            !disabled && "cursor-pointer hover:underline"
          )}
          title={disabled ? undefined : "双击编辑"}
        >
          {value || "—"}
        </span>
        {!disabled && (
          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
            {field === "doc_date" && (
              <button
                type="button"
                onClick={handleIconClick}
                className="rounded p-0.5 text-ink-soft hover:bg-black/5 hover:text-ink"
                title="编辑日期"
              >
                <Calendar className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={handleIconClick}
              className="rounded p-0.5 text-ink-soft hover:bg-black/5 hover:text-ink"
              title="编辑"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </dd>
    </>
  );
}
