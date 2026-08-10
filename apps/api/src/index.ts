import { Hono } from "hono";
import type { Env } from "./types";
import { health } from "./routes/health";

const app = new Hono<{ Bindings: Env }>();

// 所有 API 挂在 /api 前缀下（同域部署，前端以 /api/* 调用）
app.route("/api/health", health);

export default app;
