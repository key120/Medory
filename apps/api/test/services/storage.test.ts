import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  PRESIGN_EXPIRES_SECONDS,
  buildR2Key,
  buildThumbKey,
  computeSha256Hex,
  deleteByPrefix,
  extensionForMime,
  presignGet,
  presignPut,
} from "../../src/services/storage";

describe("extensionForMime", () => {
  it("映射受支持的 MIME", () => {
    expect(extensionForMime("image/jpeg")).toBe("jpg");
    expect(extensionForMime("image/png")).toBe("png");
    expect(extensionForMime("image/webp")).toBe("webp");
    expect(extensionForMime("image/heic")).toBe("heic");
    expect(extensionForMime("application/pdf")).toBe("pdf");
  });

  it("未知 MIME 退化为 bin（不抛错，不影响上传主流程）", () => {
    expect(extensionForMime("application/zip")).toBe("bin");
  });
});

describe("buildR2Key", () => {
  it("按规格 3.1 组装 users/{uid}/members/{mid}/{docid}.ext", () => {
    expect(buildR2Key("u1", "m1", "d1", "image/jpeg")).toBe(
      "users/u1/members/m1/d1.jpg"
    );
  });

  it("成员不同则键不同（隔离的存储层体现）", () => {
    const a = buildR2Key("u1", "mA", "d1", "application/pdf");
    const b = buildR2Key("u1", "mB", "d1", "application/pdf");
    expect(a).not.toBe(b);
    expect(a).toContain("/members/mA/");
    expect(b).toContain("/members/mB/");
  });
});

describe("buildThumbKey", () => {
  it("与原件同前缀、同 docId，后缀 .thumb.webp（落在成员前缀下）", () => {
    expect(buildThumbKey("u1", "m1", "d1")).toBe("users/u1/members/m1/d1.thumb.webp");
  });

  it("与原件键同前缀 ⇒ 删成员的前缀清扫天然连它一起清", () => {
    const original = buildR2Key("u1", "m1", "d1", "image/jpeg");
    const thumb = buildThumbKey("u1", "m1", "d1");
    const memberPrefix = "users/u1/members/m1/";
    expect(original.startsWith(memberPrefix)).toBe(true);
    expect(thumb.startsWith(memberPrefix)).toBe(true);
    // 且缩略图键与原件键不同（是独立对象，不会覆盖原件）
    expect(thumb).not.toBe(original);
  });

  it("成员不同则键不同（隔离的存储层体现）", () => {
    expect(buildThumbKey("u1", "mA", "d1")).not.toBe(buildThumbKey("u1", "mB", "d1"));
  });
});

describe("computeSha256Hex", () => {
  it("空输入命中已知向量", async () => {
    const hex = await computeSha256Hex(new ArrayBuffer(0));
    expect(hex).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it('"abc" 命中已知向量，且为 64 位小写 hex', async () => {
    const hex = await computeSha256Hex(new TextEncoder().encode("abc").buffer as ArrayBuffer);
    expect(hex).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("presignPut", () => {
  // 说明：只断言签名 URL 形状。Miniflare 无本地 S3 端点，无法真正 PUT。
  it("生成指向 R2 S3 端点、带完整 SigV4 查询参数的 PUT URL", async () => {
    const raw = await presignPut(env, "users/u1/members/m1/d1.jpg", "image/jpeg");
    const url = new URL(raw);

    expect(url.host).toBe(`${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`);
    expect(url.pathname).toBe(`/${env.R2_BUCKET_NAME}/users/u1/members/m1/d1.jpg`);
    expect(url.searchParams.get("X-Amz-Expires")).toBe(String(PRESIGN_EXPIRES_SECONDS));
    expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get("X-Amz-Credential")).toContain(env.R2_ACCESS_KEY_ID);
  });

  it("把 content-type 纳入签名头（依赖 allHeaders:true，否则 R2 不校验类型）", async () => {
    const raw = await presignPut(env, "users/u1/members/m1/d1.pdf", "application/pdf");
    const signedHeaders = new URL(raw).searchParams.get("X-Amz-SignedHeaders") ?? "";
    expect(signedHeaders).toContain("content-type");
    expect(signedHeaders).toContain("host");
  });

  // ---- 原件内容校验绑定（P1 修复）：checksum 头必须进签名，值变签名必须变 ----
  it("原件签名纳入 x-amz-checksum-sha256；校验值不同则签名不同（内容被绑进签名）", async () => {
    const checksum = "ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0="; // SHA-256("abc")
    const raw = await presignPut(env, "users/u1/members/m1/d1.jpg", "image/jpeg", checksum);
    const url = new URL(raw);

    expect(url.searchParams.get("X-Amz-SignedHeaders")).toContain("x-amz-checksum-sha256");
    // 同 key + 不同 checksum ⇒ 签名必须不同：否则内容没进签名，覆盖防护失效
    const other = new URL(
      await presignPut(env, "users/u1/members/m1/d1.jpg", "image/jpeg", "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=")
    );
    expect(url.searchParams.get("X-Amz-Signature")).not.toBe(other.searchParams.get("X-Amz-Signature"));
  });

  it("不传 checksum（缩略图等无内容绑定的旁路）时不签 checksum 头", async () => {
    const raw = await presignPut(env, "users/u1/members/m1/d1.thumb.webp", "image/webp");
    expect(new URL(raw).searchParams.get("X-Amz-SignedHeaders") ?? "").not.toContain("checksum");
  });

  it("不同 key 产生不同签名（签名确实绑定了对象路径）", async () => {
    const a = new URL(await presignPut(env, "users/u1/members/mA/d1.jpg", "image/jpeg"));
    const b = new URL(await presignPut(env, "users/u1/members/mB/d1.jpg", "image/jpeg"));
    expect(a.searchParams.get("X-Amz-Signature")).not.toBe(b.searchParams.get("X-Amz-Signature"));
  });
});

describe("presignGet", () => {
  it("生成带签名的 GET URL", async () => {
    const url = new URL(await presignGet(env, "users/u1/members/m1/d1.pdf"));
    expect(url.pathname).toBe(`/${env.R2_BUCKET_NAME}/users/u1/members/m1/d1.pdf`);
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get("X-Amz-Expires")).toBe(String(PRESIGN_EXPIRES_SECONDS));
  });
});

describe("deleteByPrefix", () => {
  it("删掉前缀下全部对象，且不碰其他成员的前缀", async () => {
    await env.BUCKET.put("users/u1/members/mA/d1.jpg", "a");
    await env.BUCKET.put("users/u1/members/mA/d2.jpg", "b");
    await env.BUCKET.put("users/u1/members/mB/d3.jpg", "c");

    const deleted = await deleteByPrefix(env, "users/u1/members/mA/");
    expect(deleted).toBe(2);

    expect(await env.BUCKET.head("users/u1/members/mA/d1.jpg")).toBeNull();
    expect(await env.BUCKET.head("users/u1/members/mA/d2.jpg")).toBeNull();
    // 关键隔离断言：B 的对象必须完好
    expect(await env.BUCKET.head("users/u1/members/mB/d3.jpg")).not.toBeNull();
  });

  it("前缀下无对象时返回 0", async () => {
    expect(await deleteByPrefix(env, "users/u1/members/empty/")).toBe(0);
  });
});
