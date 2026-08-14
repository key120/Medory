import { z } from "zod";

// 档案画像字段（对应规格 3.1 members 表）。gender/blood_type 用宽松字符串，
// 前端下拉约束取值；数组字段前端传数组，后端序列化为 JSON string 存 D1。
export const createMemberSchema = z.object({
  name: z.string().min(1, "档案名称必填"),
  gender: z.enum(["male", "female", "other"]).optional(),
  birth_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "格式 YYYY-MM-DD")
    .optional(),
  height_cm: z.number().positive().optional(),
  weight_kg: z.number().positive().optional(),
  blood_type: z.enum(["A", "B", "AB", "O"]).optional(),
  chronic_conditions: z.array(z.string()).optional(),
  allergies: z.array(z.string()).optional(),
  long_term_meds: z.array(z.string()).optional(),
  notes: z.string().optional(),
});

export const updateMemberSchema = createMemberSchema.partial().extend({
  gender: z.enum(["male", "female", "other"]).nullable().optional(),
  birth_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "格式 YYYY-MM-DD")
    .nullable()
    .optional(),
  height_cm: z.number().positive().nullable().optional(),
  weight_kg: z.number().positive().nullable().optional(),
  blood_type: z.enum(["A", "B", "AB", "O"]).nullable().optional(),
  notes: z.string().nullable().optional(),
});

export type CreateMemberInput = z.infer<typeof createMemberSchema>;
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

// 档案完整详情（从 D1 读出后，数组字段已由 JSON.parse 还原）
export interface MemberDetail {
  id: string;
  name: string;
  gender: "male" | "female" | "other" | null;
  birth_date: string | null;
  height_cm: number | null;
  weight_kg: number | null;
  blood_type: "A" | "B" | "AB" | "O" | null;
  chronic_conditions: string[];
  allergies: string[];
  long_term_meds: string[];
  notes: string | null;
  created_at: number;
  updated_at: number;
}

// 列表项：详情 + 文档/会话计数（M1 计数恒 0，见 Task 5）
export interface MemberSummary extends MemberDetail {
  document_count: number;
  conversation_count: number;
}
