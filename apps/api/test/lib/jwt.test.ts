import { describe, expect, it } from "vitest";
import { signSession, verifySession } from "../../src/lib/jwt";

const SECRET = "test-secret-please-change";

describe("session jwt", () => {
  it("签发的 token 可被同密钥验证并取回 sub", async () => {
    const token = await signSession({ sub: "user-123" }, SECRET);
    const payload = await verifySession(token, SECRET);
    expect(payload?.sub).toBe("user-123");
  });

  it("错误密钥验证返回 null", async () => {
    const token = await signSession({ sub: "user-123" }, SECRET);
    expect(await verifySession(token, "wrong-secret")).toBeNull();
  });

  it("垃圾 token 验证返回 null", async () => {
    expect(await verifySession("not-a-jwt", SECRET)).toBeNull();
  });
});
