import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createWebappSessionRoutes } from "../src/webapp/routes.ts";
import { WebappSessionStore } from "../src/webapp/store.ts";

async function newStore(): Promise<WebappSessionStore> {
  const dir = await mkdtemp(join(tmpdir(), "jw-webapp-routes-test-"));
  return new WebappSessionStore(`${dir}/session.json`);
}

test("webapp routes: GET /webapp-session renders HTML form", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store);
  const resp = await handler(
    new Request("http://localhost/webapp-session", { method: "GET" }),
  );
  assert.deepStrictEqual(resp?.status, 200);
  assert.deepStrictEqual(
    resp?.headers.get("content-type"),
    "text/html; charset=utf-8",
  );
  assert.ok(resp);
  const body = await resp.text();
  assert.ok(body.includes("<form"), body);
  assert.ok(body.includes('name="cookie"'), body);
  assert.ok(body.includes('name="csrfToken"'), body);
  assert.ok(body.includes('name="companyId"'), body);
});

test("webapp routes: POST /webapp-session/save persists values", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store);
  const body = new URLSearchParams({
    cookie: "_jw_session=saved",
    csrfToken: "csrf-xyz",
    companyId: "company-42",
  });
  const resp = await handler(
    new Request("http://localhost/webapp-session/save", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    }),
  );
  assert.deepStrictEqual(resp?.status, 302);
  const loaded = await store.load();
  assert.deepStrictEqual(loaded?.cookie, "_jw_session=saved");
  assert.deepStrictEqual(loaded?.csrfToken, "csrf-xyz");
  assert.deepStrictEqual(loaded?.companyId, "company-42");
});

test("webapp routes: POST /webapp-session/save rejects missing fields", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store);
  const body = new URLSearchParams({
    cookie: "c",
    csrfToken: "t",
    companyId: "",
  });
  const resp = await handler(
    new Request("http://localhost/webapp-session/save", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    }),
  );
  assert.deepStrictEqual(resp?.status, 400);
  assert.deepStrictEqual(await store.load(), null);
});

test("webapp routes: POST /webapp-session/clear removes session", async () => {
  const store = await newStore();
  await store.save({
    cookie: "c",
    csrfToken: "t",
    companyId: "id",
  });
  const handler = createWebappSessionRoutes(store);
  const resp = await handler(
    new Request("http://localhost/webapp-session/clear", { method: "POST" }),
  );
  assert.deepStrictEqual(resp?.status, 302);
  assert.deepStrictEqual(await store.load(), null);
});

test("webapp routes: GET /webapp-session/status shows has_session without leaking values", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store);

  // No session
  const resp1 = await handler(
    new Request("http://localhost/webapp-session/status", { method: "GET" }),
  );
  assert.deepStrictEqual(resp1?.status, 200);
  assert.ok(resp1);
  const body1 = (await resp1.json()) as Record<string, unknown>;
  assert.deepStrictEqual(body1.has_session, false);

  // With session
  await store.save({
    cookie: "super-secret-cookie",
    csrfToken: "super-secret-csrf",
    companyId: "company-id",
  });
  const resp2 = await handler(
    new Request("http://localhost/webapp-session/status", { method: "GET" }),
  );
  assert.ok(resp2);
  const body2 = (await resp2.json()) as Record<string, unknown>;
  assert.deepStrictEqual(body2.has_session, true);
  // saved_at should be present
  if (typeof body2.saved_at !== "string") {
    throw new Error(`expected saved_at string, got ${typeof body2.saved_at}`);
  }
  // Must not leak the values
  const raw = JSON.stringify(body2);
  if (
    raw.includes("super-secret-cookie") ||
    raw.includes("super-secret-csrf")
  ) {
    throw new Error(`status endpoint leaked session values: ${raw}`);
  }
});

test("webapp routes: returns null for non-matching paths", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store);
  const resp = await handler(
    new Request("http://localhost/other", { method: "GET" }),
  );
  assert.deepStrictEqual(resp, null);
});

test("webapp routes: POST /webapp-session/save accepts an empty CSRF token", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store);
  const resp = await handler(
    new Request("http://localhost/webapp-session/save", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        cookie: "c",
        csrfToken: "",
        companyId: "id",
      }).toString(),
    }),
  );
  assert.equal(resp?.status, 302);
  assert.equal((await store.load())?.companyId, "id");
});
