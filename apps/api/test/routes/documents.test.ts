import { env, applyD1Migrations } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { unzipSync } from "fflate";
import { app } from "../../src/index";
import { computeSha256Hex } from "../../src/services/storage";
import { createMemberFor, registerUser, seedPendingDocument } from "../helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  // 先删 documents（级联清 chunks/facts），再删 members、users，遵守外键顺序。
  await env.DB.exec("DELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;");
});
afterEach(() => {
  vi.restoreAllMocks();
});

// ---- 本文件内的小工具（app/env 在此作用域内可用）----

function docsBase(memberId: string): string {
  return `/api/members/${memberId}/documents`;
}

async function presign(
  cookie: string,
  memberId: string,
  body: Record<string, unknown>,
  query = ""
): Promise<Response> {
  return app.request(
    `${docsBase(memberId)}/presign${query}`,
    {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    env
  );
}

async function rowById(id: string) {
  return env.DB.prepare(
    `SELECT id, member_id, user_id, r2_key, size_bytes, sha256, parse_status, parse_error,
            parse_generation, parse_claimed, deletion_requested, parse_started_at
     FROM documents WHERE id = ?`
  )
    .bind(id)
    .first<{
      id: string;
      member_id: string;
      user_id: string;
      r2_key: string;
      size_bytes: number;
      sha256: string;
      parse_status: string;
      parse_error: string | null;
      parse_generation: number;
      parse_claimed: number;
      deletion_requested: number;
      parse_started_at: number | null;
    }>();
}

async function countBySha(memberId: string, sha256: string): Promise<number> {
  const r = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM documents WHERE member_id = ? AND sha256 = ?"
  )
    .bind(memberId, sha256)
    .first<{ n: number }>();
  return r?.n ?? -1;
}

// presign 一份文档并把与之匹配的对象写入 R2，返回可供 complete 使用的资料。
async function presignAndPut(
  cookie: string,
  memberId: string,
  content: string,
  mime = "image/jpeg"
): Promise<{ documentId: string; r2Key: string; sha256: string; bytes: Uint8Array }> {
  const bytes = new TextEncoder().encode(content);
  const sha256 = await computeSha256Hex(bytes.buffer.slice(0) as ArrayBuffer);
  const res = await presign(cookie, memberId, {
    file_name: "报告.jpg",
    mime_type: mime,
    size_bytes: bytes.byteLength,
    sha256,
  });
  expect(res.status).toBe(201);
  const { document_id } = await res.json<{ document_id: string }>();
  const row = await rowById(document_id);
  await env.BUCKET.put(row!.r2_key, bytes);
  return { documentId: document_id, r2Key: row!.r2_key, sha256, bytes };
}

// ============ Step 1：资源守卫与可信成员边界 ============
describe("文档资源守卫与可信成员边界", () => {
  it("跨成员访问具体文档返回 404，且 body 仅 { error: NOT_FOUND }", async () => {
    const a = await registerUser(app, env, "doc-a@example.com");
    const b = await registerUser(app, env, "doc-b@example.com");
    const aMember = await createMemberFor(app, env, a.cookie, "A");
    const bMember = await createMemberFor(app, env, b.cookie, "B");
    const doc = await seedPendingDocument(env, a.userId, aMember, "d-a", "a".repeat(64));

    const response = await app.request(
      `${docsBase(bMember)}/${doc.id}`,
      { headers: { cookie: b.cookie } },
      env
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "NOT_FOUND" });
  });

  it("body/query 伪造 member_id 不改变可信成员（只认 URL）", async () => {
    const user = await registerUser(app, env, "doc-c@example.com");
    const first = await createMemberFor(app, env, user.cookie, "第一档案");
    const second = await createMemberFor(app, env, user.cookie, "第二档案");

    const response = await presign(
      user.cookie,
      second,
      {
        member_id: first,
        file_name: "报告.jpg",
        mime_type: "image/jpeg",
        size_bytes: 4,
        sha256: "b".repeat(64),
      },
      `?member_id=${first}`
    );

    expect(response.status).toBe(201);
    const row = await env.DB.prepare("SELECT member_id FROM documents WHERE sha256 = ?")
      .bind("b".repeat(64))
      .first<{ member_id: string }>();
    expect(row?.member_id).toBe(second);
  });
});

// ============ Step 7：路由装配 —— 未登录一律 401 ============
describe("文档端点未登录一律 401（挂载前缀正确）", () => {
  it("八个端点均返回 401 UNAUTHORIZED", async () => {
    const cases: [string, string][] = [
      ["POST", `${docsBase("m1")}/presign`],
      ["POST", `${docsBase("m1")}/d1/complete`],
      ["GET", docsBase("m1")],
      ["GET", `${docsBase("m1")}/d1`],
      ["GET", `${docsBase("m1")}/d1/file`],
      ["GET", `${docsBase("m1")}/d1/thumb`],
      ["POST", `${docsBase("m1")}/d1/reparse`],
      ["DELETE", `${docsBase("m1")}/d1`],
    ];
    for (const [method, path] of cases) {
      const res = await app.request(path, { method }, env);
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(await res.json(), `${method} ${path}`).toEqual({ error: "UNAUTHORIZED" });
    }
  });
});

// ============ Step 3：presign ============
describe("presign", () => {
  it("首次返回 201 并落一条 pending 行", async () => {
    const u = await registerUser(app, env, "p1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const res = await presign(u.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: "c".repeat(64),
    });
    expect(res.status).toBe(201);
    const body = await res.json<{
      document_id: string;
      upload_url: string | null;
      duplicate: boolean;
      duplicate_parse_status: string | null;
    }>();
    expect(typeof body.document_id).toBe("string");
    expect(typeof body.upload_url).toBe("string");
    expect(body.duplicate).toBe(false);
    expect(body.duplicate_parse_status).toBeNull();

    const row = await rowById(body.document_id);
    expect(row?.parse_status).toBe("pending");
    expect(row?.member_id).toBe(m);
    expect(await countBySha(m, "c".repeat(64))).toBe(1);
  });

  it("图片类返回 thumb_upload_url（缩略图直传 URL），PDF 则为 null", async () => {
    const u = await registerUser(app, env, "pt@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");

    const img = await presign(u.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: "a".repeat(64),
    });
    expect(img.status).toBe(201);
    const imgBody = await img.json<{ thumb_upload_url: string | null }>();
    // 图片：缩略图 PUT 已签发，且是指向 R2 的签名 URL
    expect(typeof imgBody.thumb_upload_url).toBe("string");
    expect(imgBody.thumb_upload_url).toContain("X-Amz-Signature=");
    expect(imgBody.thumb_upload_url).toContain(`/members/${m}/`);

    const pdf = await presign(u.cookie, m, {
      file_name: "报告.pdf",
      mime_type: "application/pdf",
      size_bytes: 4,
      sha256: "b".repeat(64),
    });
    expect(pdf.status).toBe(201);
    const pdfBody = await pdf.json<{ thumb_upload_url: string | null }>();
    // 非图片：无缩略图
    expect(pdfBody.thumb_upload_url).toBeNull();
  });

  it("非法 body 返回 400", async () => {
    const u = await registerUser(app, env, "p2@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const res = await presign(u.cookie, m, { file_name: "", mime_type: "image/gif", size_bytes: -1, sha256: "z" });
    expect(res.status).toBe(400);
  });

  it("同成员重复 hash（pending）复用同一 id 与 r2_key，不建第二行", async () => {
    const u = await registerUser(app, env, "p3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const first = await presign(u.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: "d".repeat(64),
    });
    const firstBody = await first.json<{ document_id: string }>();
    const firstRow = await rowById(firstBody.document_id);

    const second = await presign(u.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: "d".repeat(64),
    });
    expect(second.status).toBe(200);
    const secondBody = await second.json<{ document_id: string; upload_url: string | null }>();
    expect(secondBody.document_id).toBe(firstBody.document_id);
    expect(typeof secondBody.upload_url).toBe("string"); // pending 可恢复：仍签名
    const secondRow = await rowById(secondBody.document_id);
    expect(secondRow?.r2_key).toBe(firstRow?.r2_key);
    expect(await countBySha(m, "d".repeat(64))).toBe(1);
  });

  it("UPLOAD_ 失败行重新签名复用同一 id 与 r2_key 并重置为 pending", async () => {
    const u = await registerUser(app, env, "p4@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const first = await presign(u.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: "e".repeat(64),
    });
    const { document_id } = await first.json<{ document_id: string }>();
    const before = await rowById(document_id);
    // 模拟上传校验失败：置 failed + UPLOAD_ 前缀错误
    await env.DB.prepare(
      "UPDATE documents SET parse_status='failed', parse_error='UPLOAD_HASH_MISMATCH' WHERE id=?"
    )
      .bind(document_id)
      .run();

    const retry = await presign(u.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: "e".repeat(64),
    });
    expect(retry.status).toBe(200);
    const retryBody = await retry.json<{ document_id: string; upload_url: string | null }>();
    expect(retryBody.document_id).toBe(document_id);
    expect(typeof retryBody.upload_url).toBe("string");
    const after = await rowById(document_id);
    expect(after?.r2_key).toBe(before?.r2_key);
    expect(after?.parse_status).toBe("pending");
    expect(after?.parse_error).toBeNull();
    expect(await countBySha(m, "e".repeat(64))).toBe(1);
  });

  it("非可恢复的重复（done）返回 duplicate=true 且不签名", async () => {
    const u = await registerUser(app, env, "p5@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const first = await presign(u.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: "f".repeat(64),
    });
    const { document_id } = await first.json<{ document_id: string }>();
    await env.DB.prepare("UPDATE documents SET parse_status='done' WHERE id=?").bind(document_id).run();

    const dup = await presign(u.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: "f".repeat(64),
    });
    expect(dup.status).toBe(200);
    const body = await dup.json<{
      document_id: string;
      upload_url: string | null;
      duplicate: boolean;
      duplicate_parse_status: string | null;
    }>();
    expect(body.document_id).toBe(document_id);
    expect(body.duplicate).toBe(true);
    expect(body.upload_url).toBeNull();
    expect(body.duplicate_parse_status).toBe("done");
    expect(await countBySha(m, "f".repeat(64))).toBe(1);
  });

  it("并发相同 hash 的 presign：最多一条 201，D1 最终只有一行，绝不 500", async () => {
    const u = await registerUser(app, env, "p6@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const payload = {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: "1".repeat(64),
    };
    const [r1, r2] = await Promise.all([presign(u.cookie, m, payload), presign(u.cookie, m, payload)]);
    const statuses = [r1.status, r2.status];
    expect(statuses.filter((s) => s === 500)).toHaveLength(0);
    expect(statuses.filter((s) => s === 201).length).toBeLessThanOrEqual(1);
    for (const s of statuses) expect([200, 201, 409]).toContain(s);
    expect(await countBySha(m, "1".repeat(64))).toBe(1);
  });

  // ---- 去重归属错位（P1 修复）：findBySha 必须带 user_id，恢复 UPDATE 失败必须关闭 ----
  // 脏行构造：member_id 属于当前用户的成员，但 user_id/r2_key 指向另一用户（历史脏数据、
  // 手工迁移错位的形态）。找不到属主匹配行时绝不签名、绝不泄露存在性。
  async function seedMisplacedPending(
    memberId: string,
    strangerId: string,
    sha256: string
  ): Promise<string> {
    const docId = "misplaced-" + sha256.slice(0, 6);
    const strangerKey = `users/${strangerId}/members/m-stranger/${docId}.jpg`;
    await env.DB.prepare(
      `INSERT INTO documents
         (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256, parse_status, created_at)
       VALUES (?, ?, ?, ?, 'stranger.jpg', 'image/jpeg', 4, ?, 'pending', ?)`
    )
      .bind(docId, memberId, strangerId, strangerKey, sha256, Date.now())
      .run();
    return docId;
  }

  it("归属错位的 pending 脏行：跨用户 presign 返回 404，不签名、不泄露他人行", async () => {
    const owner = await registerUser(app, env, "owner@example.com");
    const stranger = await registerUser(app, env, "stranger@example.com");
    const m = await createMemberFor(app, env, owner.cookie, "档案");
    const sha = "9a".padEnd(64, "0");
    const docId = await seedMisplacedPending(m, stranger.userId, sha);
    const strangerKeyBefore = (
      await env.DB.prepare("SELECT r2_key FROM documents WHERE id=?").bind(docId).first<{ r2_key: string }>()
    )?.r2_key;

    const res = await presign(owner.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: sha,
    });

    // fail closed：不把他人行当自己的可恢复上传，也不暴露 duplicate/document_id
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
    // 他人行原样保留（不修复、不删除——清理是运维动作，不是本请求的职责）
    const after = await rowById(docId);
    expect(after?.r2_key).toBe(strangerKeyBefore);
    expect(after?.parse_status).toBe("pending");
  });

  it("归属错位的 UPLOAD_ failed 脏行：同样 404，绝不给他人 r2_key 再签名", async () => {
    const owner = await registerUser(app, env, "owner2@example.com");
    const stranger = await registerUser(app, env, "stranger2@example.com");
    const m = await createMemberFor(app, env, owner.cookie, "档案");
    const sha = "9b".padEnd(64, "0");
    const docId = await seedMisplacedPending(m, stranger.userId, sha);
    await env.DB.prepare(
      "UPDATE documents SET parse_status='failed', parse_error='UPLOAD_HASH_MISMATCH' WHERE id=?"
    )
      .bind(docId)
      .run();

    const res = await presign(owner.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: sha,
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
    const after = await rowById(docId);
    expect(after?.parse_status).toBe("failed"); // 未被重置为 pending
    expect(after?.parse_error).toBe("UPLOAD_HASH_MISMATCH");
  });

  it("归属错位的 done 脏行：404 而非 duplicate=true（不泄露他人文档状态）", async () => {
    const owner = await registerUser(app, env, "owner3@example.com");
    const stranger = await registerUser(app, env, "stranger3@example.com");
    const m = await createMemberFor(app, env, owner.cookie, "档案");
    const sha = "9c".padEnd(64, "0");
    const docId = await seedMisplacedPending(m, stranger.userId, sha);
    await env.DB.prepare("UPDATE documents SET parse_status='done' WHERE id=?").bind(docId).run();

    const res = await presign(owner.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: sha,
    });

    // 旧行为：duplicate=true + 他人 document_id/done 状态 —— 存在性泄露
    expect(res.status).toBe(404);
    const body = await res.json<{ document_id?: string; duplicate?: boolean }>();
    expect(body.duplicate).toBeUndefined();
    expect(body.document_id).toBeUndefined();
  });

  it("同成员跨用户重复 sha（A、B 各有同 hash 行）：findBySha 只命中本人行", async () => {
    // members 表隔离保证 member 属于单个 user；这里验证 user_id 谓词本身：
    // 用 A 的成员 + B 手工插入的行（模拟脏数据）。脏行占着 (member_id, sha256)
    // 唯一索引的槽位 ⇒ A 无法插入第二行；findBySha（带 user_id）查不到本人行
    // ⇒ fail closed 404，绝不把 B 的行当 A 的可恢复上传。
    const a = await registerUser(app, env, "sha-a@example.com");
    const b = await registerUser(app, env, "sha-b@example.com");
    const m = await createMemberFor(app, env, a.cookie, "档案");
    const sha = "9d".padEnd(64, "0");
    await seedMisplacedPending(m, b.userId, sha);

    const res = await presign(a.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256: sha,
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
    // 两行并存（脏行未被触碰）；A 没有建出第二行
    const rows = await env.DB.prepare(
      "SELECT user_id FROM documents WHERE member_id = ? AND sha256 = ?"
    )
      .bind(m, sha)
      .all<{ user_id: string }>();
    expect(rows.results.map((r) => r.user_id)).toEqual([b.userId]);
  });
});

// ============ Step 4：complete ============
describe("complete", () => {
  it("校验通过 → 202 processing、generation++、恰好一条队列消息", async () => {
    const u = await registerUser(app, env, "c1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const { documentId } = await presignAndPut(u.cookie, m, "hello-doc");

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(
      `${docsBase(m)}/${documentId}/complete`,
      { method: "POST", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ document_id: documentId, parse_status: "processing" });

    const row = await rowById(documentId);
    expect(row?.parse_status).toBe("processing");
    expect(row?.parse_generation).toBe(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0][0]).toMatchObject({
      document_id: documentId,
      member_id: m,
      user_id: u.userId,
      parse_generation: 1,
    });
  });

  it("size 不符 → 409 UPLOAD_INVALID、行 failed(UPLOAD_SIZE_MISMATCH)、不入队", async () => {
    const u = await registerUser(app, env, "c2@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const bytes = new TextEncoder().encode("data"); // size 4
    const sha256 = await computeSha256Hex(bytes.buffer.slice(0) as ArrayBuffer);
    const pres = await presign(u.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256,
    });
    const { document_id } = await pres.json<{ document_id: string }>();
    const row = await rowById(document_id);
    // 上传一个比声明 size_bytes(4) 更大的对象（8 字节）：presign 不约束 Content-Length，
    // complete 必须用 head() 的元数据大小在读取 body 之前就拒绝，驱动 head() 拒绝路径。
    await env.BUCKET.put(row!.r2_key, new TextEncoder().encode("datadata"));

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(
      `${docsBase(m)}/${document_id}/complete`,
      { method: "POST", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "UPLOAD_INVALID" });
    const after = await rowById(document_id);
    expect(after?.parse_status).toBe("failed");
    expect(after?.parse_error).toBe("UPLOAD_SIZE_MISMATCH");
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("hash 不符（size 相同）→ 409、行 failed(UPLOAD_HASH_MISMATCH)、不入队", async () => {
    const u = await registerUser(app, env, "c3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const bytes = new TextEncoder().encode("data"); // size 4
    const sha256 = await computeSha256Hex(bytes.buffer.slice(0) as ArrayBuffer);
    const pres = await presign(u.cookie, m, {
      file_name: "报告.jpg",
      mime_type: "image/jpeg",
      size_bytes: 4,
      sha256,
    });
    const { document_id } = await pres.json<{ document_id: string }>();
    const row = await rowById(document_id);
    // 相同尺寸(4)、不同内容 → 通过 size 校验，卡在 hash
    await env.BUCKET.put(row!.r2_key, new TextEncoder().encode("abcd"));

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(
      `${docsBase(m)}/${document_id}/complete`,
      { method: "POST", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "UPLOAD_INVALID" });
    const after = await rowById(document_id);
    expect(after?.parse_status).toBe("failed");
    expect(after?.parse_error).toBe("UPLOAD_HASH_MISMATCH");
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("并发/重复 complete：只有一个 202，仅一条队列消息，generation 仅 +1", async () => {
    const u = await registerUser(app, env, "c4@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const { documentId } = await presignAndPut(u.cookie, m, "concurrent-doc");

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const [r1, r2] = await Promise.all([
      app.request(`${docsBase(m)}/${documentId}/complete`, { method: "POST", headers: { cookie: u.cookie } }, env),
      app.request(`${docsBase(m)}/${documentId}/complete`, { method: "POST", headers: { cookie: u.cookie } }, env),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 202]);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const row = await rowById(documentId);
    expect(row?.parse_status).toBe("processing");
    expect(row?.parse_generation).toBe(1);
  });

  it("已 done 的 complete 幂等返回 200 当前状态，不入队", async () => {
    const u = await registerUser(app, env, "c5@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const { documentId } = await presignAndPut(u.cookie, m, "done-doc");
    await env.DB.prepare("UPDATE documents SET parse_status='done' WHERE id=?").bind(documentId).run();

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(
      `${docsBase(m)}/${documentId}/complete`,
      { method: "POST", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ document_id: documentId, parse_status: "done" });
    expect(sendSpy).not.toHaveBeenCalled();
  });
});

// ============ Step 5：列表、详情、file ============
describe("列表 / 详情 / file", () => {
  it("列表只读当前成员的文档（不跨成员、不跨用户）", async () => {
    const a = await registerUser(app, env, "l1@example.com");
    const c = await registerUser(app, env, "l2@example.com");
    const aMember = await createMemberFor(app, env, a.cookie, "A档案");
    const aOther = await createMemberFor(app, env, a.cookie, "A另一档案");
    const cMember = await createMemberFor(app, env, c.cookie, "C档案");
    await seedPendingDocument(env, a.userId, aMember, "la-1", "a1".padEnd(64, "0"));
    await seedPendingDocument(env, a.userId, aMember, "la-2", "a2".padEnd(64, "0"));
    await seedPendingDocument(env, a.userId, aOther, "lo-1", "ao".padEnd(64, "0"));
    await seedPendingDocument(env, c.userId, cMember, "lc-1", "c1".padEnd(64, "0"));

    const res = await app.request(docsBase(aMember), { headers: { cookie: a.cookie } }, env);
    expect(res.status).toBe(200);
    const list = await res.json<{ id: string; member_id: string }[]>();
    expect(list).toHaveLength(2);
    for (const d of list) expect(d.member_id).toBe(aMember);
    expect(list.map((d) => d.id).sort()).toEqual(["la-1", "la-2"]);

    // 跨用户访问 A 的成员 → requireMemberAccess 404
    const cross = await app.request(docsBase(aMember), { headers: { cookie: c.cookie } }, env);
    expect(cross.status).toBe(404);
  });

  it("详情返回解析后的 payload 与 facts", async () => {
    const u = await registerUser(app, env, "l3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "det-1", "de".padEnd(64, "0"));
    await env.DB.prepare(
      "UPDATE documents SET parse_status='done', doc_type='lab_report', content_md='# 全文', summary='摘要', payload=? WHERE id=?"
    )
      .bind(JSON.stringify({ items: [{ name: "空腹血糖", value: 6.1 }] }), doc.id)
      .run();
    await env.DB.prepare(
      `INSERT INTO document_facts
        (id, document_id, member_id, category, name, name_norm, value_num, value_text, unit,
         ref_low, ref_high, abnormal_flag, fact_date, source_quote)
       VALUES (?, ?, ?, 'lab', '空腹血糖', 'glucose_fasting', 6.1, NULL, 'mmol/L', 3.9, 6.1, 'normal', '2026-01-01', '空腹血糖 6.1')`
    )
      .bind("fact-1", doc.id, m)
      .run();

    const res = await app.request(`${docsBase(m)}/${doc.id}`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(200);
    const body = await res.json<{
      doc_type: string;
      content_md: string;
      payload: { items: { name: string }[] };
      facts: { name: string }[];
    }>();
    expect(body.doc_type).toBe("lab_report");
    expect(body.content_md).toBe("# 全文");
    expect(body.payload.items[0].name).toBe("空腹血糖");
    expect(body.facts).toHaveLength(1);
    expect(body.facts[0].name).toBe("空腹血糖");
  });

  it("file 端点 302 到当前成员的签名 URL", async () => {
    const u = await registerUser(app, env, "l4@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "file-1", "fi".padEnd(64, "0"));
    const res = await app.request(`${docsBase(m)}/${doc.id}/file`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(302);
    const loc = res.headers.get("location") ?? "";
    expect(loc).toContain(`/members/${m}/`);
    expect(loc).toContain("X-Amz-Signature=");
  });

  it("thumb 端点命中缩略图对象时流式回源，带 image/jpeg + private 缓存头", async () => {
    const u = await registerUser(app, env, "th1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "thumb-1", "th".padEnd(64, "0"));
    // 缩略图键与服务端 buildThumbKey 一致：与原件同前缀、同 docId、后缀 .thumb.jpg
    const thumbKey = `users/${u.userId}/members/${m}/${doc.id}.thumb.jpg`;
    await env.BUCKET.put(thumbKey, "JPEG-THUMB-BYTES");

    const res = await app.request(`${docsBase(m)}/${doc.id}/thumb`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(await res.text()).toBe("JPEG-THUMB-BYTES");
  });

  it("thumb 端点未命中缩略图（老文档）回退原件 302", async () => {
    const u = await registerUser(app, env, "th2@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "thumb-2", "t2".padEnd(64, "0"));

    const res = await app.request(`${docsBase(m)}/${doc.id}/thumb`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(302);
    const loc = res.headers.get("location") ?? "";
    expect(loc).toContain(`/members/${m}/`);
    expect(loc).toContain("X-Amz-Signature=");
  });

  // 迁移兼容：缩略图键从 .thumb.webp 改为 .thumb.jpg（Safari 无 WebP 编码器）。
  // 线上已存量 36 个 webp 缩略图，必须继续可用，否则存量用户的卡片退回拉 4MB 原件。
  it("thumb 端点回退到存量 webp 缩略图（.thumb.webp），按其真实格式回源", async () => {
    const u = await registerUser(app, env, "th4@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "thumb-4", "t4".padEnd(64, "0"));
    // 只写旧格式缩略图，不写新的 .jpg
    await env.BUCKET.put(`users/${u.userId}/members/${m}/${doc.id}.thumb.webp`, "OLD-WEBP-BYTES");

    const res = await app.request(`${docsBase(m)}/${doc.id}/thumb`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(200);
    // 内容类型必须是对象真实格式，否则浏览器按错误类型解码会失败
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(await res.text()).toBe("OLD-WEBP-BYTES");
  });

  it("thumb 端点优先返回新格式 .jpg（两种格式并存时）", async () => {
    const u = await registerUser(app, env, "th5@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "thumb-5", "t5".padEnd(64, "0"));
    await env.BUCKET.put(`users/${u.userId}/members/${m}/${doc.id}.thumb.jpg`, "NEW-JPEG-BYTES");
    await env.BUCKET.put(`users/${u.userId}/members/${m}/${doc.id}.thumb.webp`, "OLD-WEBP-BYTES");

    const res = await app.request(`${docsBase(m)}/${doc.id}/thumb`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(await res.text()).toBe("NEW-JPEG-BYTES");
  });

  it("跨成员取缩略图返回 404（守卫在位，且不因缓存头泄露存在性）", async () => {
    const u = await registerUser(app, env, "th3@example.com");
    const a = await createMemberFor(app, env, u.cookie, "甲");
    const b = await createMemberFor(app, env, u.cookie, "乙");
    // 文档属于成员 a，且真的写了缩略图对象；用成员 b 的路径去取必须 404，绝不回源他人缩略图
    const doc = await seedPendingDocument(env, u.userId, a, "thumb-3", "t3".padEnd(64, "0"));
    await env.BUCKET.put(`users/${u.userId}/members/${a}/${doc.id}.thumb.jpg`, "A-THUMB");

    const res = await app.request(`${docsBase(b)}/${doc.id}/thumb`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
  });
});

// ============ Step 5：reparse ============
describe("reparse", () => {
  it("failed 文档 reparse → 202 processing、generation++、入队一次", async () => {
    const u = await registerUser(app, env, "r1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "rp-1", "rp".padEnd(64, "0"));
    await env.DB.prepare("UPDATE documents SET parse_status='failed', parse_error='PARSE_BOOM' WHERE id=?")
      .bind(doc.id)
      .run();

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(
      `${docsBase(m)}/${doc.id}/reparse`,
      { method: "POST", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ document_id: doc.id, parse_status: "processing" });
    const row = await rowById(doc.id);
    expect(row?.parse_status).toBe("processing");
    expect(row?.parse_generation).toBe(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it("pending 文档 reparse → 409 REPARSE_NOT_ALLOWED，不入队", async () => {
    const u = await registerUser(app, env, "r2@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "rp-2", "rq".padEnd(64, "0"));

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(
      `${docsBase(m)}/${doc.id}/reparse`,
      { method: "POST", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "REPARSE_NOT_ALLOWED" });
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("done document reparse returns 202 and enqueues once", async () => {
    const u = await registerUser(app, env, "r3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "rp-3", "rz".padEnd(64, "0"));
    await env.DB.prepare("UPDATE documents SET parse_status='done' WHERE id=?").bind(doc.id).run();

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(
      `${docsBase(m)}/${doc.id}/reparse`,
      { method: "POST", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(202);
    expect((await rowById(doc.id))?.parse_status).toBe("processing");
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it("processing document reparse still 409", async () => {
    const u = await registerUser(app, env, "r4@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "rp-4", "rw".padEnd(64, "0"));
    await env.DB.prepare("UPDATE documents SET parse_status='processing' WHERE id=?").bind(doc.id).run();

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(
      `${docsBase(m)}/${doc.id}/reparse`,
      { method: "POST", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(409);
    expect(sendSpy).not.toHaveBeenCalled();
  });
});

describe("parse recovery", () => {
  const NOW = 1_800_000_000_000;
  const TIMEOUT = 20 * 60 * 1000;

  beforeEach(() => {
    // 在注册/JWT 签发前固定服务器时间，不依赖客户端提交的时钟。
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });

  async function seed(status: string, startedAt: number | null, deletionRequested = 0) {
    const u = await registerUser(app, env, "recovery@example.com");
    const m = await createMemberFor(app, env, u.cookie, "恢复档案");
    const doc = await seedPendingDocument(env, u.userId, m, "recovery-doc", "f".repeat(64));
    await env.DB.prepare("UPDATE documents SET parse_status=?,parse_started_at=?,parse_generation=7,parse_claimed=?,deletion_requested=? WHERE id=?")
      .bind(status, startedAt, status === "processing" ? 1 : 0, deletionRequested, doc.id).run();
    return { u, m, doc };
  }

  it.each([
    ["boundary", "processing", NOW - TIMEOUT, 0, true],
    ["expired", "processing", NOW - TIMEOUT - 1, 0, true],
    ["active", "processing", NOW - TIMEOUT + 1, 0, false],
    ["legacy", "processing", null, 0, false],
    ["future", "processing", NOW + 1, 0, false],
    ["negative", "processing", -1, 0, false],
    ["pending", "pending", NOW - TIMEOUT, 0, false],
    ["deleting", "deleting", NOW - TIMEOUT, 0, false],
    ["deletion_requested", "processing", NOW - TIMEOUT, 1, false],
    ["failed", "failed", null, 0, true],
    ["partial", "partial", null, 0, true],
    ["done", "done", null, 0, true],
  ] as const)("%s: detail permission and reparse agree", async (_label, status, startedAt, deletionRequested, allowed) => {
    const { u, m, doc } = await seed(status, startedAt, deletionRequested);
    const detail = await app.request(`${docsBase(m)}/${doc.id}`, { headers: { cookie: u.cookie } }, env);
    expect(detail.status).toBe(200);
    const body = await detail.json<{ reparse_allowed: boolean }>();
    expect(body.reparse_allowed).toBe(allowed);
    expect(body).not.toHaveProperty("parse_started_at");
    expect(body).not.toHaveProperty("deletion_requested");
    expect((await rowById(doc.id))?.parse_status).toBe(status); // GET 不隐式改写状态
    const send = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(`${docsBase(m)}/${doc.id}/reparse`, { method: "POST", headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(allowed ? 202 : 409);
    expect(send).toHaveBeenCalledTimes(allowed ? 1 : 0);
    if (allowed) {
      expect(await rowById(doc.id)).toMatchObject({ parse_status: "processing", parse_generation: 8, parse_claimed: 0, parse_started_at: NOW });
      expect(send).toHaveBeenCalledWith({ document_id: doc.id, member_id: m, user_id: u.userId, parse_generation: 8 });
    } else {
      expect(await rowById(doc.id)).toMatchObject({ parse_status: status, parse_generation: 7, parse_started_at: startedAt });
    }
  });

  it("concurrent reparse of expired claim enqueues once", async () => {
    const { u, m, doc } = await seed("processing", NOW - TIMEOUT);
    const send = vi.spyOn(env.PARSE_QUEUE, "send");
    const responses = await Promise.all([1, 2].map(() => app.request(`${docsBase(m)}/${doc.id}/reparse`, { method: "POST", headers: { cookie: u.cookie } }, env)));
    expect(responses.map((res) => res.status).sort()).toEqual([202, 409]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await rowById(doc.id)).toMatchObject({ parse_generation: 8, parse_claimed: 0, parse_started_at: NOW });
  });

  it("fresh claim between read and UPDATE is not preempted", async () => {
    const { u, m, doc } = await seed("processing", NOW - TIMEOUT);
    await env.DB.prepare("UPDATE documents SET parse_claimed=0 WHERE id=?").bind(doc.id).run();
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      const statement = prepare(sql);
      if (!sql.includes("RETURNING parse_generation")) return statement;
      return {
        bind: (...args: unknown[]) => {
          const bound = statement.bind(...args);
          return { first: async () => {
            await prepare("UPDATE documents SET parse_started_at=?,parse_claimed=1 WHERE id=?").bind(NOW, doc.id).run();
            return bound.first();
          } };
        },
      } as unknown as D1PreparedStatement;
    });
    const send = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(`${docsBase(m)}/${doc.id}/reparse`, { method: "POST", headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect(await rowById(doc.id)).toMatchObject({ parse_generation: 7, parse_claimed: 1, parse_started_at: NOW });
  });

  it("completed newer generation between read and UPDATE is not restarted", async () => {
    const { u, m, doc } = await seed("processing", NOW - TIMEOUT);
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      const statement = prepare(sql);
      if (!sql.includes("RETURNING parse_generation")) return statement;
      return { bind: (...args: unknown[]) => {
        const bound = statement.bind(...args);
        return { first: async () => {
          await prepare("UPDATE documents SET parse_generation=8,parse_status='done',parse_claimed=0,parse_started_at=NULL WHERE id=?").bind(doc.id).run();
          return bound.first();
        } };
      } } as unknown as D1PreparedStatement;
    });
    const send = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(`${docsBase(m)}/${doc.id}/reparse`, { method: "POST", headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect(await rowById(doc.id)).toMatchObject({ parse_status: "done", parse_generation: 8, parse_claimed: 0, parse_started_at: null });
  });

  it.each(["complete", "reparse"])("%s send acknowledgement failure cannot clear a consumer's fresh claim", async (entry) => {
    const { u, m, doc } = await seed("processing", NOW - TIMEOUT);
    const id = entry === "complete" ? (await presignAndPut(u.cookie, m, "ack race original")).documentId : doc.id;
    vi.spyOn(env.PARSE_QUEUE, "send").mockImplementationOnce(async () => {
      await env.DB.prepare("UPDATE documents SET parse_claimed=1,parse_started_at=? WHERE id=?").bind(NOW + 1, id).run();
      throw new Error("QUEUE_ACK_LOST");
    });
    const res = await app.request(`${docsBase(m)}/${id}/${entry}`, { method: "POST", headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(500);
    expect(await rowById(id)).toMatchObject({ parse_status: "processing", parse_claimed: 1, parse_started_at: NOW + 1 });
  });

  it("queue send failure leaves expired recovery retryable", async () => {
    const { u, m, doc } = await seed("processing", NOW - TIMEOUT);
    const send = vi.spyOn(env.PARSE_QUEUE, "send").mockRejectedValueOnce(new Error("QUEUE_UNAVAILABLE"));
    const res = await app.request(`${docsBase(m)}/${doc.id}/reparse`, { method: "POST", headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(500);
    expect(await rowById(doc.id)).toMatchObject({ parse_status: "failed", parse_error: "QUEUE_SEND_FAILED", parse_generation: 8, parse_claimed: 0, parse_started_at: null });
    const retry = await app.request(`${docsBase(m)}/${doc.id}/reparse`, { method: "POST", headers: { cookie: u.cookie } }, env);
    expect(retry.status).toBe(202);
    expect(send).toHaveBeenCalledTimes(2);
    expect((await rowById(doc.id))?.parse_generation).toBe(9);
  });

  it("client time and permission cannot force an active parse to restart", async () => {
    const { u, m, doc } = await seed("processing", NOW);
    const send = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(`${docsBase(m)}/${doc.id}/reparse?parse_started_at=0&reparse_allowed=true`, {
      method: "POST", headers: { cookie: u.cookie, "content-type": "application/json" },
      body: JSON.stringify({ parse_started_at: 0, reparse_allowed: true, member_id: "other" }),
    }, env);
    expect(res.status).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect(await rowById(doc.id)).toMatchObject({ parse_generation: 7, parse_claimed: 1, parse_started_at: NOW });
  });

  it("expired parse recovery remains member and user scoped", async () => {
    const { u, m, doc } = await seed("processing", NOW - TIMEOUT);
    const otherMember = await createMemberFor(app, env, u.cookie, "另一个档案");
    const otherUser = await registerUser(app, env, "other-recovery@example.com");
    const send = vi.spyOn(env.PARSE_QUEUE, "send");
    for (const [target, cookie] of [[otherMember, u.cookie], [m, otherUser.cookie]]) {
      const res = await app.request(`${docsBase(target)}/${doc.id}/reparse`, { method: "POST", headers: { cookie } }, env);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "NOT_FOUND" });
    }
    expect(send).not.toHaveBeenCalled();
    expect(await rowById(doc.id)).toMatchObject({ member_id: m, user_id: u.userId, parse_generation: 7, parse_claimed: 1 });
  });

  it("complete records enqueue time and clears it on send failure", async () => {
    const u = await registerUser(app, env, "complete-time@example.com");
    const m = await createMemberFor(app, env, u.cookie, "时间档案");
    const first = await presignAndPut(u.cookie, m, "first image");
    const ok = await app.request(`${docsBase(m)}/${first.documentId}/complete`, { method: "POST", headers: { cookie: u.cookie } }, env);
    expect(ok.status).toBe(202);
    expect((await rowById(first.documentId))?.parse_started_at).toBe(NOW);
    const second = await presignAndPut(u.cookie, m, "second image");
    vi.spyOn(env.PARSE_QUEUE, "send").mockRejectedValueOnce(new Error("QUEUE_UNAVAILABLE"));
    const failed = await app.request(`${docsBase(m)}/${second.documentId}/complete`, { method: "POST", headers: { cookie: u.cookie } }, env);
    expect(failed.status).toBe(500);
    expect(await rowById(second.documentId)).toMatchObject({ parse_status: "pending", parse_started_at: null });
  });
});

// ============ Step 5：delete + finalizeDeletion ============
describe("delete", () => {
  it("未 claim 的删除：清 R2 与 D1，返回 200", async () => {
    const u = await registerUser(app, env, "x1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "del-1", "x1".padEnd(64, "0"));
    // 同时落一个缩略图对象，验证删除会连它一起清（否则遗留孤儿缩略图）
    const thumbKey = `users/${u.userId}/members/${m}/${doc.id}.thumb.jpg`;
    await env.BUCKET.put(thumbKey, "THUMB");
    expect(await env.BUCKET.head(doc.r2Key)).not.toBeNull();
    expect(await env.BUCKET.head(thumbKey)).not.toBeNull();

    const res = await app.request(
      `${docsBase(m)}/${doc.id}`,
      { method: "DELETE", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await rowById(doc.id)).toBeNull();
    expect(await env.BUCKET.head(doc.r2Key)).toBeNull();
    expect(await env.BUCKET.head(thumbKey)).toBeNull();
  });

  it("删除时连存量 webp 格式的旧缩略图一起清（迁移期不留孤儿对象）", async () => {
    const u = await registerUser(app, env, "x1b@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "del-1b", "x1b".padEnd(64, "0"));
    // 迁移前写入的旧格式缩略图
    const legacyThumbKey = `users/${u.userId}/members/${m}/${doc.id}.thumb.webp`;
    await env.BUCKET.put(legacyThumbKey, "LEGACY-THUMB");
    expect(await env.BUCKET.head(legacyThumbKey)).not.toBeNull();

    const res = await app.request(
      `${docsBase(m)}/${doc.id}`,
      { method: "DELETE", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(200);
    expect(await env.BUCKET.head(legacyThumbKey)).toBeNull();
  });

  it("已 claim 的删除也同步清理三处存储并 200（回归：不再返回 202、不再永久卡 deleting）", async () => {
    const u = await registerUser(app, env, "x2@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "del-2", "x2".padEnd(64, "0"));
    // 模拟被 consumer 占用：历史上这会让删除只标记 + 202，把清理交给从不清 R2/D1 的 consumer
    await env.DB.prepare("UPDATE documents SET parse_claimed=1, parse_status='processing' WHERE id=?")
      .bind(doc.id)
      .run();

    const res = await app.request(
      `${docsBase(m)}/${doc.id}`,
      { method: "DELETE", headers: { cookie: u.cookie } },
      env
    );
    // 即使被 claim 也同步清干净并 200；generation+1 已经把在途 consumer 的 finalize CAS 打失败
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await rowById(doc.id)).toBeNull();
    expect(await env.BUCKET.head(doc.r2Key)).toBeNull();
  });

  it("卡在 deleting 的行可被再次删除彻底清理（回归：历史永久卡死、零恢复路径的 bug）", async () => {
    const u = await registerUser(app, env, "x3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "del-3", "x3".padEnd(64, "0"));
    // 直接摆成历史卡死态：deletion_requested=1 + deleting + 曾被 claim（旧代码此后 DELETE 恒 409）
    await env.DB.prepare(
      "UPDATE documents SET deletion_requested=1, parse_status='deleting', parse_claimed=1 WHERE id=?"
    )
      .bind(doc.id)
      .run();
    expect(await env.BUCKET.head(doc.r2Key)).not.toBeNull();

    const res = await app.request(
      `${docsBase(m)}/${doc.id}`,
      { method: "DELETE", headers: { cookie: u.cookie } },
      env
    );
    // 现在应彻底清理并 200，而不是旧的 409 DELETE_ALREADY_IN_PROGRESS
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await rowById(doc.id)).toBeNull();
    expect(await env.BUCKET.head(doc.r2Key)).toBeNull();
  });
});

// ============ 成员删除级联清理其文档（members.ts DELETE 复用 finalizeDeletion + 前缀清扫）============
describe("成员删除级联清理其文档", () => {
  it("删除成员会删掉其文档行、R2 原件与成员行本身", async () => {
    const u = await registerUser(app, env, "mc1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "待整体删除");
    const doc = await seedPendingDocument(env, u.userId, m, "mc-1", "mc".padEnd(64, "0"));
    // 前置：文档行与 R2 原件都在
    expect(await rowById(doc.id)).not.toBeNull();
    expect(await env.BUCKET.head(doc.r2Key)).not.toBeNull();

    const res = await app.request(
      `/api/members/${m}`,
      { method: "DELETE", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    // (a) 文档行已从 D1 删除
    expect(await rowById(doc.id)).toBeNull();
    // (b) R2 原件已删除
    expect(await env.BUCKET.head(doc.r2Key)).toBeNull();
    // (c) 成员行已删除（详情 404）
    const detail = await app.request(`/api/members/${m}`, { headers: { cookie: u.cookie } }, env);
    expect(detail.status).toBe(404);
  });
});

// ============ Step 6：成员列表 document_count ============
describe("成员列表 document_count", () => {
  it("反映真实文档数，0 文档为 0，不跨成员/用户泄露", async () => {
    const a = await registerUser(app, env, "dc1@example.com");
    const c = await registerUser(app, env, "dc2@example.com");
    const aMember = await createMemberFor(app, env, a.cookie, "有文档");
    const aEmpty = await createMemberFor(app, env, a.cookie, "空档案");
    const cMember = await createMemberFor(app, env, c.cookie, "别人档案");
    await seedPendingDocument(env, a.userId, aMember, "dc-1", "d1".padEnd(64, "0"));
    await seedPendingDocument(env, a.userId, aMember, "dc-2", "d2".padEnd(64, "0"));
    await seedPendingDocument(env, c.userId, cMember, "dc-3", "d3".padEnd(64, "0"));

    const res = await app.request("/api/members", { headers: { cookie: a.cookie } }, env);
    const list = await res.json<{ id: string; document_count: number; conversation_count: number }[]>();
    const withDocs = list.find((x) => x.id === aMember);
    const empty = list.find((x) => x.id === aEmpty);
    expect(list.map((x) => x.id).sort()).toEqual([aEmpty, aMember].sort());
    expect(withDocs?.document_count).toBe(2);
    expect(withDocs?.conversation_count).toBe(0);
    expect(empty?.document_count).toBe(0);
  });
});

// ============ 批量下载：打包 zip，逐 id 三重作用域取原件 ============
describe("batch download", () => {
  it("packs selected documents into a zip", async () => {
    const u = await registerUser(app, env, "z1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const d1 = await seedPendingDocument(env, u.userId, m, "z-doc-1", "z1".padEnd(64, "0"));
    const d2 = await seedPendingDocument(env, u.userId, m, "z-doc-2", "z2".padEnd(64, "0"));

    const res = await app.request(
      `${docsBase(m)}/download`,
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ document_ids: [d1.id, d2.id] }),
      },
      env
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/zip");
    expect(res.headers.get("content-disposition")).toContain("%E5%81%A5%E5%BA%B7%E8%B5%84%E6%96%99"); // 健康资料 URL 编码
    const files = Object.keys(unzipSync(new Uint8Array(await res.arrayBuffer())));
    expect(files).toHaveLength(2);
  });

  it("用 store（不压缩）流式打包：同名去重、内容原样，且压缩方法必须是 0 而非 DEFLATE", async () => {
    const u = await registerUser(app, env, "z5@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    // seedPendingDocument 的 file_name 都是「报告.jpg」⇒ 触发同名去重（报告.jpg + 报告-2.jpg）
    const a = await seedPendingDocument(env, u.userId, m, "z5-a", "z5a".padEnd(64, "0"));
    const b = await seedPendingDocument(env, u.userId, m, "z5-b", "z5b".padEnd(64, "0"));
    await env.BUCKET.put(a.r2Key, "AAAA");
    await env.BUCKET.put(b.r2Key, "BBBB");

    const res = await app.request(
      `${docsBase(m)}/download`,
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ document_ids: [a.id, b.id] }),
      },
      env
    );
    expect(res.status).toBe(200);
    const buf = new Uint8Array(await res.arrayBuffer());
    // 首条 local file header：PK\x03\x04；偏移 8 的 2 字节小端 = 压缩方法。store=0，DEFLATE=8。
    // 对已压缩图片跑 DEFLATE 只烧 CPU 曾触发 Worker exceededCpu ⇒ 这里钉死「绝不回退成 8」。
    expect([buf[0], buf[1], buf[2], buf[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(buf[8] | (buf[9] << 8)).toBe(0);
    // 内容原样可解 + 同名去重
    const files = unzipSync(buf);
    const dec = (name: string) => new TextDecoder().decode(files[name]);
    expect(Object.keys(files).sort()).toEqual(["报告-2.jpg", "报告.jpg"]);
    expect(dec("报告.jpg")).toBe("AAAA");
    expect(dec("报告-2.jpg")).toBe("BBBB");
  });

  it("skips ids belonging to other members", async () => {
    const u = await registerUser(app, env, "z2@example.com");
    const m1 = await createMemberFor(app, env, u.cookie, "甲");
    const m2 = await createMemberFor(app, env, u.cookie, "乙");
    const mine = await seedPendingDocument(env, u.userId, m1, "z-mine", "za".padEnd(64, "0"));
    const other = await seedPendingDocument(env, u.userId, m2, "z-other", "zb".padEnd(64, "0"));

    // 让两份文档可区分，使断言能证明「存活的是 m1、不是 m2」——防止误 scope 到 m2 的变异假绿
    await env.BUCKET.put(mine.r2Key, "MINE-CONTENT");
    await env.BUCKET.put(other.r2Key, "OTHER-CONTENT");
    await env.DB.prepare("UPDATE documents SET file_name='mine.txt' WHERE id=?").bind(mine.id).run();
    await env.DB.prepare("UPDATE documents SET file_name='other.txt' WHERE id=?").bind(other.id).run();

    const res = await app.request(
      `${docsBase(m1)}/download`,
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ document_ids: [mine.id, other.id] }),
      },
      env
    );
    expect(res.status).toBe(200);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const names = Object.keys(files);
    expect(names).toEqual(["mine.txt"]); // 只有 m1 的进包；m2 的被三重作用域过滤
    expect(new TextDecoder().decode(files["mine.txt"])).toBe("MINE-CONTENT"); // 且内容确为 m1 的
  });

  it("empty document_ids returns 400", async () => {
    const u = await registerUser(app, env, "z3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const res = await app.request(
      `${docsBase(m)}/download`,
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ document_ids: [] }),
      },
      env
    );
    expect(res.status).toBe(400);
  });

  it("total size over budget returns 400 BATCH_TOO_LARGE", async () => {
    const u = await registerUser(app, env, "z4@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "z-big", "zc".padEnd(64, "0"));
    await env.DB.prepare("UPDATE documents SET size_bytes=? WHERE id=?")
      .bind(200 * 1024 * 1024, doc.id)
      .run();

    const res = await app.request(
      `${docsBase(m)}/download`,
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ document_ids: [doc.id] }),
      },
      env
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "BATCH_TOO_LARGE" });
  });
});

// ============ PATCH 端点：手动修正 doc_date 和 institution ============
describe("PATCH /api/members/:memberId/documents/:docId - 手动修正元数据", () => {
  it("成功更新 doc_date", async () => {
    const user = await registerUser(app, env, "patch1@example.com");
    const member = await createMemberFor(app, env, user.cookie, "档案");
    const doc = await seedPendingDocument(env, user.userId, member, "patch-d1", "p1".padEnd(64, "0"));

    const res = await app.request(
      `${docsBase(member)}/${doc.id}`,
      {
        method: "PATCH",
        headers: { cookie: user.cookie, "content-type": "application/json" },
        body: JSON.stringify({ doc_date: "2024-03-15" }),
      },
      env
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    // 验证数据库已更新
    const row = await env.DB.prepare("SELECT doc_date FROM documents WHERE id = ?")
      .bind(doc.id)
      .first<{ doc_date: string | null }>();
    expect(row?.doc_date).toBe("2024-03-15");
  });

  it("成功更新 institution", async () => {
    const user = await registerUser(app, env, "patch2@example.com");
    const member = await createMemberFor(app, env, user.cookie, "档案");
    const doc = await seedPendingDocument(env, user.userId, member, "patch-d2", "p2".padEnd(64, "0"));

    const res = await app.request(
      `${docsBase(member)}/${doc.id}`,
      {
        method: "PATCH",
        headers: { cookie: user.cookie, "content-type": "application/json" },
        body: JSON.stringify({ institution: "北京协和医院" }),
      },
      env
    );

    expect(res.status).toBe(200);
    const row = await env.DB.prepare("SELECT institution FROM documents WHERE id = ?")
      .bind(doc.id)
      .first<{ institution: string | null }>();
    expect(row?.institution).toBe("北京协和医院");
  });

  it("成功同时更新 doc_date 和 institution", async () => {
    const user = await registerUser(app, env, "patch3@example.com");
    const member = await createMemberFor(app, env, user.cookie, "档案");
    const doc = await seedPendingDocument(env, user.userId, member, "patch-d3", "p3".padEnd(64, "0"));

    const res = await app.request(
      `${docsBase(member)}/${doc.id}`,
      {
        method: "PATCH",
        headers: { cookie: user.cookie, "content-type": "application/json" },
        body: JSON.stringify({ doc_date: "2024-03-15", institution: "上海瑞金医院" }),
      },
      env
    );

    expect(res.status).toBe(200);
    const row = await env.DB.prepare("SELECT doc_date, institution FROM documents WHERE id = ?")
      .bind(doc.id)
      .first<{ doc_date: string | null; institution: string | null }>();
    expect(row?.doc_date).toBe("2024-03-15");
    expect(row?.institution).toBe("上海瑞金医院");
  });

  it("将 doc_date 更新为 null", async () => {
    const user = await registerUser(app, env, "patch4@example.com");
    const member = await createMemberFor(app, env, user.cookie, "档案");
    const doc = await seedPendingDocument(env, user.userId, member, "patch-d4", "p4".padEnd(64, "0"));

    // 先设置一个日期
    await env.DB.prepare("UPDATE documents SET doc_date = '2024-01-01' WHERE id = ?")
      .bind(doc.id)
      .run();

    // 更新为 null
    const res = await app.request(
      `${docsBase(member)}/${doc.id}`,
      {
        method: "PATCH",
        headers: { cookie: user.cookie, "content-type": "application/json" },
        body: JSON.stringify({ doc_date: null }),
      },
      env
    );

    expect(res.status).toBe(200);
    const row = await env.DB.prepare("SELECT doc_date FROM documents WHERE id = ?")
      .bind(doc.id)
      .first<{ doc_date: string | null }>();
    expect(row?.doc_date).toBeNull();
  });

  it("日期格式无效返回 400", async () => {
    const user = await registerUser(app, env, "patch5@example.com");
    const member = await createMemberFor(app, env, user.cookie, "档案");
    const doc = await seedPendingDocument(env, user.userId, member, "patch-d5", "p5".padEnd(64, "0"));

    const res = await app.request(
      `${docsBase(member)}/${doc.id}`,
      {
        method: "PATCH",
        headers: { cookie: user.cookie, "content-type": "application/json" },
        body: JSON.stringify({ doc_date: "2024/03/15" }), // 错误格式
      },
      env
    );

    expect(res.status).toBe(400);
    const body = await res.json<{ error: string }>();
    expect(body.error).toBe("VALIDATION");
  });

  it("空请求体返回 400", async () => {
    const user = await registerUser(app, env, "patch6@example.com");
    const member = await createMemberFor(app, env, user.cookie, "档案");
    const doc = await seedPendingDocument(env, user.userId, member, "patch-d6", "p6".padEnd(64, "0"));

    const res = await app.request(
      `${docsBase(member)}/${doc.id}`,
      {
        method: "PATCH",
        headers: { cookie: user.cookie, "content-type": "application/json" },
        body: JSON.stringify({}),
      },
      env
    );

    expect(res.status).toBe(400);
  });

  it("跨成员更新返回 404", async () => {
    const userA = await registerUser(app, env, "patch-a@example.com");
    const userB = await registerUser(app, env, "patch-b@example.com");
    const memberA = await createMemberFor(app, env, userA.cookie, "A");
    const memberB = await createMemberFor(app, env, userB.cookie, "B");
    const doc = await seedPendingDocument(env, userA.userId, memberA, "patch-d7", "p7".padEnd(64, "0"));

    const res = await app.request(
      `${docsBase(memberB)}/${doc.id}`,
      {
        method: "PATCH",
        headers: { cookie: userB.cookie, "content-type": "application/json" },
        body: JSON.stringify({ doc_date: "2024-03-15" }),
      },
      env
    );

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
  });

  it("未登录返回 401", async () => {
    const user = await registerUser(app, env, "patch-unauth@example.com");
    const member = await createMemberFor(app, env, user.cookie, "档案");
    const doc = await seedPendingDocument(env, user.userId, member, "patch-d8", "p8".padEnd(64, "0"));

    const res = await app.request(
      `${docsBase(member)}/${doc.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ doc_date: "2024-03-15" }),
      },
      env
    );

    expect(res.status).toBe(401);
  });
});
