import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../src/lib/password";

describe("password hashing", () => {
  it("哈希串含算法与迭代次数标识", async () => {
    const h = await hashPassword("hunter2pass");
    expect(h.startsWith("pbkdf2$100000$")).toBe(true);
    expect(h.split("$")).toHaveLength(4);
  });

  it("正确密码校验通过", async () => {
    const h = await hashPassword("hunter2pass");
    expect(await verifyPassword("hunter2pass", h)).toBe(true);
  });

  it("错误密码校验失败", async () => {
    const h = await hashPassword("hunter2pass");
    expect(await verifyPassword("wrongpass", h)).toBe(false);
  });

  it("相同密码两次哈希因随机盐而不同", async () => {
    const a = await hashPassword("samepass");
    const b = await hashPassword("samepass");
    expect(a).not.toBe(b);
  });
});
