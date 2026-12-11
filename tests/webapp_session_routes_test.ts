import { assertEquals, assertStringIncludes } from "@std/assert";
import { createWebappSessionRoutes } from "../src/webapp/routes.ts";
import { WebappSessionStore } from "../src/webapp/store.ts";

async function newStore(): Promise<WebappSessionStore> {
  const dir = await Deno.makeTempDir({ prefix: "jw-webapp-routes-test-" });
  return new WebappSessionStore(`${dir}/session.json`);
}

Deno.test("webapp routes: GET /webapp-session renders HTML form", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store);
  const resp = await handler(
    new Request("http://localhost/webapp-session", { method: "GET" }),
  );
  assertEquals(resp?.status, 200);
  assertEquals(resp?.headers.get("content-type"), "text/html; charset=utf-8");
  const body = await resp!.text();
  assertStringIncludes(body, "<form");
  assertStringIncludes(body, 'name="cookie"');
  assertStringIncludes(body, 'name="csrfToken"');
  assertStringIncludes(body, 'name="companyId"');
});

Deno.test("webapp routes: POST /webapp-session/save persists values", async () => {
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
  assertEquals(resp?.status, 302);
  const loaded = await store.load();
  assertEquals(loaded?.cookie, "_jw_session=saved");
  assertEquals(loaded?.csrfToken, "csrf-xyz");
  assertEquals(loaded?.companyId, "company-42");
});

Deno.test("webapp routes: POST /webapp-session/save rejects missing fields", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store);
  const body = new URLSearchParams({
    cookie: "c",
    csrfToken: "",
    companyId: "id",
  });
  const resp = await handler(
    new Request("http://localhost/webapp-session/save", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    }),
  );
  assertEquals(resp?.status, 400);
  assertEquals(await store.load(), null);
});

Deno.test("webapp routes: POST /webapp-session/clear removes session", async () => {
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
  assertEquals(resp?.status, 302);
  assertEquals(await store.load(), null);
});

Deno.test("webapp routes: GET /webapp-session/status shows has_session without leaking values", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store);

  // No session
  const resp1 = await handler(
    new Request("http://localhost/webapp-session/status", { method: "GET" }),
  );
  assertEquals(resp1?.status, 200);
  const body1 = await resp1!.json();
  assertEquals(body1.has_session, false);

  // With session
  await store.save({
    cookie: "super-secret-cookie",
    csrfToken: "super-secret-csrf",
    companyId: "company-id",
  });
  const resp2 = await handler(
    new Request("http://localhost/webapp-session/status", { method: "GET" }),
  );
  const body2 = await resp2!.json();
  assertEquals(body2.has_session, true);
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

Deno.test("webapp routes: returns null for non-matching paths", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store);
  const resp = await handler(
    new Request("http://localhost/other", { method: "GET" }),
  );
  assertEquals(resp, null);
});
