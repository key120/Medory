// 约 30 项常见医疗指标的归一化词典（规格 3.4 / document_facts.name_norm）。
// 目的：把化验单里五花八门的中文名与英文缩写收敛到稳定的规范键，供跨文档的趋势
// 检索与去重使用。归一化必须保守——只做精确匹配（中文精确、ASCII 大小写不敏感），
// 未命中一律返回 null，绝不模糊猜测，以免把不同指标错并到一起污染检索。
const NORMALIZATION_ENTRIES: Array<[string, string[]]> = [
  ["glucose_fasting", ["空腹血糖", "血糖", "FPG", "GLU"]],
  ["glucose_postprandial_2h", ["餐后2小时血糖", "餐后两小时血糖", "2hPG"]],
  ["hba1c", ["糖化血红蛋白", "HbA1c"]],
  ["blood_pressure_systolic", ["收缩压", "高压", "SBP"]],
  ["blood_pressure_diastolic", ["舒张压", "低压", "DBP"]],
  ["cholesterol_total", ["总胆固醇", "TC"]],
  ["triglycerides", ["甘油三酯", "TG"]],
  ["hdl_c", ["高密度脂蛋白胆固醇", "HDL-C", "HDL"]],
  ["ldl_c", ["低密度脂蛋白胆固醇", "LDL-C", "LDL"]],
  ["alt", ["丙氨酸氨基转移酶", "谷丙转氨酶", "ALT"]],
  ["ast", ["天门冬氨酸氨基转移酶", "谷草转氨酶", "AST"]],
  ["ggt", ["γ-谷氨酰转移酶", "谷氨酰转肽酶", "GGT"]],
  ["bilirubin_total", ["总胆红素", "TBIL"]],
  ["creatinine", ["肌酐", "CREA", "Cr"]],
  ["urea", ["尿素", "尿素氮", "BUN"]],
  ["uric_acid", ["尿酸", "UA"]],
  ["egfr", ["估算肾小球滤过率", "eGFR"]],
  ["wbc", ["白细胞计数", "白细胞", "WBC"]],
  ["rbc", ["红细胞计数", "红细胞", "RBC"]],
  ["hemoglobin", ["血红蛋白", "HGB", "Hb"]],
  ["platelets", ["血小板计数", "血小板", "PLT"]],
  ["neutrophils", ["中性粒细胞", "NEUT"]],
  ["lymphocytes", ["淋巴细胞", "LYMPH"]],
  ["crp", ["C反应蛋白", "CRP"]],
  ["esr", ["红细胞沉降率", "血沉", "ESR"]],
  ["tsh", ["促甲状腺激素", "TSH"]],
  ["ft3", ["游离三碘甲状腺原氨酸", "FT3"]],
  ["ft4", ["游离甲状腺素", "FT4"]],
  ["bmi", ["身体质量指数", "体质指数", "BMI"]],
  ["heart_rate", ["心率", "脉搏", "HR"]],
];

// 别名 → 规范键的查表。键统一小写：中文小写是恒等变换（保持精确），
// ASCII 小写实现大小写不敏感。
const TERM_LOOKUP: Map<string, string> = new Map();
for (const [canonical, aliases] of NORMALIZATION_ENTRIES) {
  for (const alias of aliases) TERM_LOOKUP.set(alias.toLowerCase(), canonical);
}

/**
 * 把指标名归一到规范键；命中返回规范键，未命中返回 null。
 * 先 trim，再按小写做精确查表：ASCII 大小写不敏感、中文精确匹配、无子串/模糊匹配。
 */
export function normalizeMedicalTerm(name: string): string | null {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  return TERM_LOOKUP.get(key) ?? null;
}
