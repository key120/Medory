import { z } from "zod";

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  db_time: z.string(),
  now: z.string(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
