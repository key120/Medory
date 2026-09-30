import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  EMPTY_MEMBER_FORM,
  formValuesToCreateInput,
  formValuesToUpdateInput,
  memberToFormValues,
  type MemberFormValues,
} from "./memberForm";
import { useCreateMember, useUpdateMember } from "./useMembers";

const GENDERS = [
  { value: "", label: "请选择" },
  { value: "male", label: "男" },
  { value: "female", label: "女" },
  { value: "other", label: "其他" },
] as const;
const BLOOD_TYPES = ["", "A", "B", "AB", "O"] as const;

export type MemberFormDialogProps =
  | { mode: "create"; open: boolean; onOpenChange: (open: boolean) => void }
  | {
      mode: "edit";
      open: boolean;
      onOpenChange: (open: boolean) => void;
      member: MemberSummary;
    };

export function MemberFormDialog(props: MemberFormDialogProps) {
  const { mode, open, onOpenChange } = props;
  const editMember = mode === "edit" ? props.member : undefined;
  const editMemberId = editMember?.id;
  const create = useCreateMember();
  const update = useUpdateMember();
  const navigate = useNavigate();
  const [values, setValues] = useState<MemberFormValues>(() =>
    editMember ? memberToFormValues(editMember) : { ...EMPTY_MEMBER_FORM },
  );
  const [error, setError] = useState<string | null>(null);
  const pending = create.isPending || update.isPending;

  useEffect(() => {
    if (!open) return;
    setValues(editMember ? memberToFormValues(editMember) : { ...EMPTY_MEMBER_FORM });
    setError(null);
  }, [mode, editMemberId, open]);

  function setField<K extends keyof MemberFormValues>(field: K, value: MemberFormValues[K]) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && pending) return;
    onOpenChange(nextOpen);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    if (!values.name.trim()) {
      setError("请填写档案名称");
      return;
    }

    try {
      if (mode === "create") {
        const member = await create.mutateAsync(formValuesToCreateInput(values));
        onOpenChange(false);
        navigate(`/app/members/${member.id}`);
      } else {
        await update.mutateAsync({
          memberId: props.member.id,
          input: formValuesToUpdateInput(values),
        });
        onOpenChange(false);
      }
    } catch {
      setError(mode === "create" ? "创建失败，请重试" : "保存失败，请重试");
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto rounded-card sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-brand">
            {mode === "create" ? "新建档案" : "编辑档案"}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="m-name">
              档案名称 <span className="text-danger">*</span>
            </Label>
            <Input
              id="m-name"
              placeholder="例如：妈妈-李楠"
              value={values.name}
              onChange={(event) => setField("name", event.target.value)}
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="m-gender">性别</Label>
              <div className="relative">
                <select
                  id="m-gender"
                  value={values.gender}
                  onChange={(event) =>
                    setField("gender", event.target.value as MemberFormValues["gender"])
                  }
                  className={cn(
                    "h-10 w-full appearance-none rounded-md border border-black/15 bg-white pl-3 pr-9 text-sm",
                    values.gender === "" ? "text-ink-soft" : "text-ink",
                  )}
                >
                  {GENDERS.map((gender) => (
                    <option key={gender.value} value={gender.value} className="text-ink">
                      {gender.label}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  aria-hidden
                  className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="m-birth">出生日期</Label>
              <Input
                id="m-birth"
                type="date"
                value={values.birthDate}
                onChange={(event) => setField("birthDate", event.target.value)}
                className={cn(
                  // Input 基类带 flex，会打乱原生 date 的 shadow 布局、让日历图标停在文本
                  // 右侧而非最右（ml-auto 因此无效）。改用绝对定位把图标钉到右侧：relative
                  // 提供定位上下文，right-[11px] + 1px 边框 = 距外框 12px，与性别/血型 chevron
                  // 的 right-3 对齐；pr-9 给图标让位，避免长日期文本压到图标下。
                  "relative pr-9 [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:right-[11px] [&::-webkit-calendar-picker-indicator]:top-1/2 [&::-webkit-calendar-picker-indicator]:-translate-y-1/2 [&::-webkit-calendar-picker-indicator]:m-0",
                  // 未选日期时「年/月/日」占位文本用辅助灰（同两个 select 的「请选择」），
                  // 选中后恢复正文色。
                  values.birthDate === "" ? "text-ink-soft" : "text-ink",
                )}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="m-height">身高(cm)</Label>
              <Input
                id="m-height"
                type="number"
                inputMode="decimal"
                value={values.heightCm}
                onChange={(event) => setField("heightCm", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="m-weight">体重(kg)</Label>
              <Input
                id="m-weight"
                type="number"
                inputMode="decimal"
                value={values.weightKg}
                onChange={(event) => setField("weightKg", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="m-blood">血型</Label>
              <div className="relative">
                <select
                  id="m-blood"
                  value={values.bloodType}
                  onChange={(event) =>
                    setField("bloodType", event.target.value as MemberFormValues["bloodType"])
                  }
                  className={cn(
                    "h-10 w-full appearance-none rounded-md border border-black/15 bg-white pl-3 pr-9 text-sm",
                    values.bloodType === "" ? "text-ink-soft" : "text-ink",
                  )}
                >
                  {BLOOD_TYPES.map((bloodType) => (
                    <option key={bloodType} value={bloodType} className="text-ink">
                      {bloodType || "请选择"}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  aria-hidden
                  className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft"
                />
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="m-chronic">慢性病（逗号分隔）</Label>
            <Input
              id="m-chronic"
              placeholder="例如：高血压, 2型糖尿病"
              value={values.chronic}
              onChange={(event) => setField("chronic", event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="m-allergy">过敏（逗号分隔）</Label>
            <Input
              id="m-allergy"
              placeholder="例如：青霉素"
              value={values.allergies}
              onChange={(event) => setField("allergies", event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="m-meds">长期用药（逗号分隔）</Label>
            <Input
              id="m-meds"
              placeholder="例如：二甲双胍"
              value={values.meds}
              onChange={(event) => setField("meds", event.target.value)}
            />
          </div>

          {error && <p className="text-sm text-danger">{error}</p>}
          <DialogFooter>
            <Button
              type="submit"
              disabled={pending}
              className="rounded-pill bg-accent text-white hover:bg-accent/90 active:scale-95"
            >
              {pending
                ? mode === "create"
                  ? "创建中…"
                  : "保存中…"
                : mode === "create"
                  ? "创建"
                  : "保存"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
