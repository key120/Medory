import { z } from "zod";

/**
 * health 端点响应契约，前后端共用。
 * db_time：D1 查询返回的时间戳（证明数据库可达）。
 * now：Worker 侧当前时间（ISO）。
 */
export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  db_time: z.string(),
  now: z.string(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
