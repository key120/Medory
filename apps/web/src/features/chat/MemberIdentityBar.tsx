import type { MemberDetail } from "@medory/shared";

/**
 * 周岁 = 纯日历比较：手工解析 YYYY-MM-DD 分量，与「今天的本地年月日」逐项比较，
 * 不经 Date(string) 的 UTC 解析，也不做任何时区偏移换算——否则 UTC-时区机器上
 * 生日当天会被算成差一岁。
 */
export function calcAge(birthDate: string, today: Date = new Date()): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthDate);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let age = today.getFullYear() - year;
  const monthNow = today.getMonth() + 1;
  const dayNow = today.getDate();
  if (monthNow < month || (monthNow === month && dayNow < day)) age -= 1;
  return age >= 0 ? age : null;
}

function genderLabel(gender: MemberDetail["gender"]): string | null {
  return gender === "male" ? "男" : gender === "female" ? "女" : gender === "other" ? "其他" : null;
}

/**
 * 会话顶部的成员身份条：当前成员是谁、多大年纪，以及固定隔离声明——
 * 提示用户本会话的回答只参考这一位成员的资料（规格 3.2 第一性约束的 UI 面）。
 */
export function MemberIdentityBar({ member }: { member: MemberDetail }) {
  const age = member.birth_date ? calcAge(member.birth_date) : null;
  const meta = [genderLabel(member.gender), age !== null ? `${age} 岁` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    // 不再是一张卡：与页面同底 + 无阴影 + 无圆角，只靠底边一条分割线与消息区分开。
    // 分割线画在整宽的外层上（而不是内层的居中列上），所以它一直延伸到视口右缘，
    // 与下面同样整宽的滚动区对齐；内层再收成与消息、输入框同一条 max-w-3xl 居中列。
    <div className="border-b border-black/10 bg-canvas">
      <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-base font-semibold text-ink">{member.name}</span>
          {meta && <span className="shrink-0 text-xs text-ink-soft">{meta}</span>}
        </div>
        <span className="text-xs text-ink-soft">本会话仅参考该成员资料</span>
      </div>
    </div>
  );
}
