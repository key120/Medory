import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("测试环境绑定", () => {
  it("D1 与 R2 binding 可用", async () => {
    expect(env.DB).toBeDefined();
    expect(env.BUCKET).toBeDefined();

    await env.BUCKET.put("smoke/probe.txt", "hello");
    const obj = await env.BUCKET.get("smoke/probe.txt");
    expect(await obj?.text()).toBe("hello");
    await env.BUCKET.delete("smoke/probe.txt");
    expect(await env.BUCKET.head("smoke/probe.txt")).toBeNull();
  });

  it("Queue producer binding 可用（send 不抛错）", async () => {
    expect(env.PARSE_QUEUE).toBeDefined();
    await expect(
      env.PARSE_QUEUE.send({ document_id: "d1", member_id: "m1", user_id: "u1", parse_generation: 1 })
    ).resolves.toBeUndefined();
  });

  it("presign 所需的 R2 S3 配置齐备", () => {
    expect(env.R2_ACCOUNT_ID).toBeTruthy();
    expect(env.R2_BUCKET_NAME).toBe("medory-files");
    expect(env.R2_ACCESS_KEY_ID).toBeTruthy();
    expect(env.R2_SECRET_ACCESS_KEY).toBeTruthy();
  });

  it("Vectorize 与 AI 在测试环境故意缺失（必须靠注入 fake，不得直连绑定）", () => {
    // 这不是缺陷：miniflare 无法模拟这两者。若某天它们变成 defined，
    // 说明有人往 vitest.config 里加了绑定，届时要重新评估注入策略。
    expect(env.VECTORIZE).toBeUndefined();
    expect(env.AI).toBeUndefined();
  });
});
