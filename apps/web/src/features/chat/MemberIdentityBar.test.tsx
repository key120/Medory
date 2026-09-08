import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { MemberDetail } from "@medory/shared";
import { calcAge, MemberIdentityBar } from "./MemberIdentityBar";

afterEach(cleanup);

const member: MemberDetail = {
  id: "member-1",
  name: "妈妈",
  gender: "female",
  birth_date: "1980-08-28",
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

describe("calcAge", () => {
  it("按本地日历比较算周岁，不做 UTC 偏移换算", () => {
    expect(calcAge("1980-08-28", new Date(2026, 7, 28))).toBe(46); // 生日当天满周岁
    expect(calcAge("1980-08-29", new Date(2026, 7, 28))).toBe(45); // 生日前一天还差一岁
    expect(calcAge("1980-08-27", new Date(2026, 7, 28))).toBe(46); // 生日已过
    expect(calcAge("2026-08-28", new Date(2026, 7, 28))).toBe(0); // 出生当天
    // 闰日生日：平年 3 月 1 日才算满
    expect(calcAge("2000-02-29", new Date(2025, 1, 28))).toBe(24);
    expect(calcAge("2000-02-29", new Date(2025, 2, 1))).toBe(25);
  });

  it("畸形日期返回 null", () => {
    expect(calcAge("not-a-date", new Date(2026, 7, 28))).toBeNull();
    expect(calcAge("1980-13-01", new Date(2026, 7, 28))).toBeNull();
  });
});

describe("MemberIdentityBar", () => {
  it("显示成员名、性别与周岁", () => {
    render(<MemberIdentityBar member={member} />);

    expect(screen.getByText("妈妈")).toBeTruthy();
    expect(screen.getByText(/46 岁/)).toBeTruthy();
  });

  it("显示固定隔离声明文案", () => {
    render(<MemberIdentityBar member={member} />);

    expect(screen.getByText("本会话仅参考该成员资料")).toBeTruthy();
  });

  it("无出生日期时不显示年龄", () => {
    render(<MemberIdentityBar member={{ ...member, birth_date: null }} />);

    expect(screen.queryByText(/岁/)).toBeNull();
    expect(screen.getByText("妈妈")).toBeTruthy();
  });

  it("动作槽渲染在隔离声明右侧、同一簇内（窄屏换行时两者一起走）", () => {
    render(
      <MemberIdentityBar member={member} action={<button type="button">新建会话</button>} />
    );

    const claim = screen.getByText("本会话仅参考该成员资料");
    const action = screen.getByRole("button", { name: "新建会话" });

    // 同一个父容器 ⇒ flex-wrap 时不会把按钮甩到声明的上一行
    expect(claim.parentElement).toBe(action.parentElement);
    expect(
      claim.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("不传 action 时不留空槽", () => {
    render(<MemberIdentityBar member={member} />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("本会话仅参考该成员资料")).toBeTruthy();
  });

  it("不再是卡片：与页面同底、无阴影，底边分割线画在整宽外层上", () => {
    const { container } = render(<MemberIdentityBar member={member} />);
    const band = container.firstElementChild as HTMLElement;

    expect(band.className).toContain("bg-canvas");
    expect(band.className).toContain("border-b");
    expect(band.className).not.toContain("shadow-");
    expect(band.className).not.toContain("rounded-");
    // 外层整宽 ⇒ 分割线一直延伸到视口右缘；居中列只在内层
    expect(band.className).not.toContain("max-w-");
    const column = band.firstElementChild as HTMLElement;
    expect(column.className).toContain("mx-auto");
    expect(column.className).toContain("max-w-3xl");
    expect(column.textContent).toContain("妈妈");
  });
});
