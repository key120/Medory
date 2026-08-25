import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/index";
import { createMemberFor, registerUser, seedPendingDocument } from "../helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  await env.DB.exec(
    "DELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;"
  );
});

function eventsUrl(memberId: string): string {
  return `/api/members/${memberId}/documents/events?once=1`;
}

describe("GET /api/members/:memberId/documents/events", () => {
  it("未登录订阅返回 401", async () => {
    const response = await app.request("/api/members/m1/documents/events", {}, env);
    expect(response.status).toBe(401);
  });

  it("订阅只推当前成员文档状态", async () => {
    const user = await registerUser(app, env, "sse@example.com");
    const a = await createMemberFor(app, env, user.cookie, "A");
    const b = await createMemberFor(app, env, user.cookie, "B");
    await seedPendingDocument(env, user.userId, a, "doc-a", "2".repeat(64));
    await seedPendingDocument(env, user.userId, b, "doc-b", "3".repeat(64));

    const response = await app.request(eventsUrl(a), { headers: { cookie: user.cookie } }, env);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await response.text();
    expect(text).toContain("event: document-status");
    expect(text).toContain('"document_id":"doc-a"');
    expect(text).not.toContain("doc-b");
  });

  it("跨用户订阅他人成员返回 404，不泄露存在性", async () => {
    const owner = await registerUser(app, env, "sse-owner@example.com");
    const other = await registerUser(app, env, "sse-other@example.com");
    const ownerMember = await createMemberFor(app, env, owner.cookie, "所有者的妈妈");
    await seedPendingDocument(env, owner.userId, ownerMember, "doc-owner", "4".repeat(64));

    const response = await app.request(eventsUrl(ownerMember), { headers: { cookie: other.cookie } }, env);

    expect(response.status).toBe(404);
    const body = await response.text();
    expect(body).not.toContain("doc-owner");
  });

  it("推送载荷是 ParseEventPayload 的五个字段", async () => {
    const user = await registerUser(app, env, "sse-payload@example.com");
    const member = await createMemberFor(app, env, user.cookie, "妈妈");
    await seedPendingDocument(env, user.userId, member, "doc-p", "5".repeat(64));

    const response = await app.request(eventsUrl(member), { headers: { cookie: user.cookie } }, env);
    const text = await response.text();

    const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
    expect(dataLine).toBeDefined();
    const payload = JSON.parse(dataLine!.slice("data: ".length)) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(
      ["doc_type", "document_id", "parse_error", "parse_status", "summary"].sort()
    );
    expect(payload.document_id).toBe("doc-p");
    expect(payload.parse_status).toBe("pending");
  });

  it("终态文档快照后即结束流，不无限轮询", async () => {
    const user = await registerUser(app, env, "sse-terminal@example.com");
    const member = await createMemberFor(app, env, user.cookie, "妈妈");
    await seedPendingDocument(env, user.userId, member, "doc-done", "6".repeat(64));
    await env.DB.prepare("UPDATE documents SET parse_status='done', doc_type='lab_report' WHERE id='doc-done'").run();

    // 不带 once：全部终态时 handler 应主动结束，否则本用例会挂到超时
    const response = await app.request(
      `/api/members/${member}/documents/events`,
      { headers: { cookie: user.cookie } },
      env
    );
    const text = await response.text();

    expect(text).toContain('"document_id":"doc-done"');
    expect(text).toContain('"parse_status":"done"');
  });

  it("events 路径不被 /:docId 详情路由吞掉", async () => {
    const user = await registerUser(app, env, "sse-route@example.com");
    const member = await createMemberFor(app, env, user.cookie, "妈妈");

    const response = await app.request(eventsUrl(member), { headers: { cookie: user.cookie } }, env);

    // 若被 /:docId 匹配，requireDocumentAccess 会因不存在的 docId="events" 返回 404
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    // 必须消费完流：未读的 SSE body 会让 vitest 隔离存储 teardown 失败（sqlite-shm 断言）
    await response.text();
  });
});
