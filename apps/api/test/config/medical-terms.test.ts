import { describe, expect, it } from "vitest";
import { normalizeMedicalTerm } from "../../src/config/medical-terms";

describe("normalizeMedicalTerm", () => {
  it("中文别名精确归一到规范键（覆盖多个类别）", () => {
    expect(normalizeMedicalTerm("空腹血糖")).toBe("glucose_fasting");
    expect(normalizeMedicalTerm("餐后两小时血糖")).toBe("glucose_postprandial_2h");
    expect(normalizeMedicalTerm("糖化血红蛋白")).toBe("hba1c");
    expect(normalizeMedicalTerm("收缩压")).toBe("blood_pressure_systolic");
    expect(normalizeMedicalTerm("低密度脂蛋白胆固醇")).toBe("ldl_c");
    expect(normalizeMedicalTerm("谷丙转氨酶")).toBe("alt");
    expect(normalizeMedicalTerm("肌酐")).toBe("creatinine");
    expect(normalizeMedicalTerm("血红蛋白")).toBe("hemoglobin");
    expect(normalizeMedicalTerm("促甲状腺激素")).toBe("tsh");
    expect(normalizeMedicalTerm("心率")).toBe("heart_rate");
  });

  it("ASCII 缩写大小写不敏感", () => {
    expect(normalizeMedicalTerm("GLU")).toBe("glucose_fasting");
    expect(normalizeMedicalTerm("glu")).toBe("glucose_fasting");
    expect(normalizeMedicalTerm("HbA1c")).toBe("hba1c");
    expect(normalizeMedicalTerm("HBA1C")).toBe("hba1c");
    expect(normalizeMedicalTerm("LDL-C")).toBe("ldl_c");
    expect(normalizeMedicalTerm("ldl-c")).toBe("ldl_c");
  });

  it("先 trim 再匹配", () => {
    expect(normalizeMedicalTerm("  空腹血糖  ")).toBe("glucose_fasting");
    expect(normalizeMedicalTerm("  GLU ")).toBe("glucose_fasting");
  });

  it("未命中返回 null，不做模糊/子串猜测", () => {
    expect(normalizeMedicalTerm("血糖值")).toBeNull(); // 含「血糖」子串但非精确键
    expect(normalizeMedicalTerm("不存在的指标")).toBeNull();
    expect(normalizeMedicalTerm("")).toBeNull();
    expect(normalizeMedicalTerm("   ")).toBeNull();
  });
});
