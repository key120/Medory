import { Hono } from "hono";
import type { AppEnv } from "./types";
import { health } from "./routes/health";
import { auth } from "./routes/auth";
import { members } from "./routes/members";
import { requireAuth } from "./middleware/require-auth";

const app = new Hono<AppEnv>();

// 所有 API 挂在 /api 前缀下（同域部署，前端以 /api/* 调用）
app.route("/api/health", health);
app.route("/api/auth", auth);

// 成员相关全部需要登录（requireAuth）；:memberId 子资源再叠加 requireMemberAccess（见 members.ts）
// 注：无尾斜杠的列表/创建路径与子资源路径都要挂 requireAuth，确保二者均过认证。
app.use("/api/members/*", requireAuth);
app.use("/api/members", requireAuth);
app.route("/api/members", members);

export default app;
