import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/index";

beforeAll(async () => {
  // 应用 migrations/ 下的 SQL，使 _health_check 表存在
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe("GET /api/health", () => {
  it("返回 200 与合法 HealthResponse", async () => {
    const res = await app.request("/api/health", {}, env);
    expect(res.status).toBe(200);

    const body = await res.json<{ status: string; db_time: string; now: string }>();
    expect(body.status).toBe("ok");
    expect(typeof body.db_time).toBe("string");
    expect(typeof body.now).toBe("string");
    // now 可被解析为合法时间
    expect(Number.isNaN(Date.parse(body.now))).toBe(false);
  });
});
