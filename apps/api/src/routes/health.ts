import { Hono } from "hono";
import type { Env } from "../types";
import type { HealthResponse } from "@medory/shared";

export const health = new Hono<{ Bindings: Env }>();

health.get("/", async (c) => {
  // 查询 D1 当前时间，证明数据库可达
  const row = await c.env.DB.prepare(
    "SELECT datetime('now') AS db_time"
  ).first<{ db_time: string }>();

  const body: HealthResponse = {
    status: "ok",
    db_time: row?.db_time ?? "",
    now: new Date().toISOString(),
  };
  return c.json(body);
});
