import { Hono } from "hono";
import type { AppEnv } from "./types";
import { health } from "./routes/health";
import { auth } from "./routes/auth";

const app = new Hono<AppEnv>();

// 所有 API 挂在 /api 前缀下（同域部署，前端以 /api/* 调用）
app.route("/api/health", health);
app.route("/api/auth", auth);

export default app;
