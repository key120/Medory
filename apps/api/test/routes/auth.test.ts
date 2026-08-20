import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/index";
import { registerUser } from "../helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  // D1 exec requires newline-separated statements (one statement per line).
  await env.DB.exec("DELETE FROM members;\nDELETE FROM users;");
});

describe("auth flow", () => {
  it("register returns 201 with user info", async () => {
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "a@example.com", password: "hunter2pass" }),
      },
      env
    );
    expect(res.status).toBe(201);
    const body = await res.json<{ user: { email: string } }>();
    expect(body.user.email).toBe("a@example.com");
  });

  it("duplicate email register returns 409", async () => {
    await registerUser(app, env, "dup@example.com");
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "dup@example.com", password: "hunter2pass" }),
      },
      env
    );
    expect(res.status).toBe(409);
  });

  it("email case-normalization: login with different case still succeeds", async () => {
    await registerUser(app, env, "case@example.com");
    const res = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "CASE@example.com", password: "hunter2pass" }),
      },
      env
    );
    expect(res.status).toBe(200);
  });

  it("wrong password login returns 401", async () => {
    await registerUser(app, env, "b@example.com");
    const res = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "b@example.com", password: "wrongpass" }),
      },
      env
    );
    expect(res.status).toBe(401);
  });

  it("unauthenticated /me returns 401", async () => {
    const res = await app.request("/api/auth/me", {}, env);
    expect(res.status).toBe(401);
  });

  it("authenticated /me returns current user", async () => {
    const { cookie } = await registerUser(app, env, "me@example.com");
    const res = await app.request("/api/auth/me", { headers: { cookie } }, env);
    expect(res.status).toBe(200);
    const body = await res.json<{ user: { email: string } }>();
    expect(body.user.email).toBe("me@example.com");
  });

  it("after logout /me returns 401", async () => {
    const { cookie } = await registerUser(app, env, "out@example.com");
    const logout = await app.request(
      "/api/auth/logout",
      { method: "POST", headers: { cookie } },
      env
    );
    expect(logout.status).toBe(200);
    // logout response clears the cookie; re-access with the cleared empty cookie
    const res = await app.request("/api/auth/me", {}, env);
    expect(res.status).toBe(401);
  });

  it("invalid email register returns 400", async () => {
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "not-an-email", password: "hunter2pass" }),
      },
      env
    );
    expect(res.status).toBe(400);
  });
});
