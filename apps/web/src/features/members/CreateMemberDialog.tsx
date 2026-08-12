import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { CreateMemberInput } from "@medory/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCreateMember } from "./useMembers";

// 逗号/顿号分隔字符串 → string[]（去空白、去空项）
function splitList(s: string): string[] {
  return s
    .split(/[,，、]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

const GENDERS = [
  { value: "", label: "未填写" },
  { value: "male", label: "男" },
  { value: "female", label: "女" },
  { value: "other", label: "其他" },
] as const;
const BLOOD_TYPES = ["", "A", "B", "AB", "O"] as const;

export function CreateMemberDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const create = useCreateMember();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [gender, setGender] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [heightCm, setHeightCm] = useState("");
  const [weightKg, setWeightKg] = useState("");
  const [bloodType, setBloodType] = useState("");
  const [chronic, setChronic] = useState("");
  const [allergies, setAllergies] = useState("");
  const [meds, setMeds] = useState("");
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setName(""); setGender(""); setBirthDate(""); setHeightCm(""); setWeightKg("");
    setBloodType(""); setChronic(""); setAllergies(""); setMeds(""); setError(null);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("请填写档案名称");
      return;
    }
    // 只把填了的字段放进 payload（空串/未填不传，交给后端可选校验）
    const input: CreateMemberInput = { name: name.trim() };
    if (gender) input.gender = gender as CreateMemberInput["gender"];
    if (birthDate) input.birth_date = birthDate;
    if (heightCm) input.height_cm = Number(heightCm);
    if (weightKg) input.weight_kg = Number(weightKg);
    if (bloodType) input.blood_type = bloodType as CreateMemberInput["blood_type"];
    if (chronic.trim()) input.chronic_conditions = splitList(chronic);
    if (allergies.trim()) input.allergies = splitList(allergies);
    if (meds.trim()) input.long_term_meds = splitList(meds);

    try {
      const member = await create.mutateAsync(input);
      reset();
      onOpenChange(false);
      navigate(`/members/${member.id}`);
    } catch {
      setError("创建失败，请重试");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto rounded-card sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-brand">新建健康档案</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="m-name">档案名称 *</Label>
            <Input id="m-name" placeholder="例如：妈妈-李楠" value={name}
              onChange={(e) => setName(e.target.value)} autoFocus />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="m-gender">性别</Label>
              <select id="m-gender" value={gender} onChange={(e) => setGender(e.target.value)}
                className="h-9 w-full rounded-md border border-black/15 bg-white px-3 text-sm">
                {GENDERS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="m-birth">出生日期</Label>
              <Input id="m-birth" type="date" value={birthDate}
                onChange={(e) => setBirthDate(e.target.value)} />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="m-height">身高(cm)</Label>
              <Input id="m-height" type="number" inputMode="decimal" value={heightCm}
                onChange={(e) => setHeightCm(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="m-weight">体重(kg)</Label>
              <Input id="m-weight" type="number" inputMode="decimal" value={weightKg}
                onChange={(e) => setWeightKg(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="m-blood">血型</Label>
              <select id="m-blood" value={bloodType} onChange={(e) => setBloodType(e.target.value)}
                className="h-9 w-full rounded-md border border-black/15 bg-white px-3 text-sm">
                {BLOOD_TYPES.map((b) => <option key={b} value={b}>{b || "未填写"}</option>)}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="m-chronic">慢性病（逗号分隔）</Label>
            <Input id="m-chronic" placeholder="高血压, 2型糖尿病" value={chronic}
              onChange={(e) => setChronic(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="m-allergy">过敏（逗号分隔）</Label>
            <Input id="m-allergy" placeholder="青霉素" value={allergies}
              onChange={(e) => setAllergies(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="m-meds">长期用药（逗号分隔）</Label>
            <Input id="m-meds" placeholder="二甲双胍" value={meds}
              onChange={(e) => setMeds(e.target.value)} />
          </div>

          {error && <p className="text-sm text-danger">{error}</p>}
          <DialogFooter>
            <Button type="submit" disabled={create.isPending}
              className="rounded-pill bg-accent text-white hover:bg-accent/90 active:scale-95">
              {create.isPending ? "创建中…" : "创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
