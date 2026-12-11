import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LoginError } from "../src/webapp/login.ts";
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

/** A stand-in for WebappLogin: scripted start/submitCode results. */
function stubLogin(opts: {
  start?: () => Promise<unknown>;
  submitCode?: (code: string) => Promise<unknown>;
  pending?: boolean;
}) {
  const codes: string[] = [];
  const signedIn = {
    status: "signed-in" as const,
    session: { cookie: "jw_gsid_prod=s", companyId: "company_1" },
  };
  return {
    codes,
    login: {
      start: (opts.start ?? (async () => signedIn)) as () => Promise<
        typeof signedIn
      >,
      submitCode: (async (code: string) => {
        codes.push(code);
        return (opts.submitCode ?? (async () => signedIn))(code);
      }) as (code: string) => Promise<typeof signedIn>,
      pending: () => opts.pending ?? false,
    },
  };
}

/** The ?success= / ?error= banner a redirect carries. */
const bannerOf = (resp: Response | null, kind: "success" | "error") =>
  new URL(
    resp?.headers.get("location") ?? "/",
    "http://localhost",
  ).searchParams.get(kind) ?? "";

const post = (path: string, form: Record<string, string> = {}) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });

test("webapp routes: the sign-in button shows only when sign-in is configured", async () => {
  const store = await newStore();
  const page = async (handler: ReturnType<typeof createWebappSessionRoutes>) =>
    (await handler(new Request("http://localhost/webapp-session")))?.text();
  assert.doesNotMatch(
    (await page(createWebappSessionRoutes(store))) ?? "",
    /webapp-session\/login/,
  );
  const { login } = stubLogin({});
  assert.match(
    (await page(createWebappSessionRoutes(store, login))) ?? "",
    /action="\/webapp-session\/login"/,
  );
});

test("webapp routes: a sign-in waiting for a code shows the code form", async () => {
  const { login } = stubLogin({ pending: true });
  const body = await (
    await createWebappSessionRoutes(
      await newStore(),
      login,
    )(new Request("http://localhost/webapp-session"))
  )?.text();
  assert.match(body ?? "", /action="\/webapp-session\/code"/);
  assert.match(body ?? "", /autocomplete="one-time-code"/);
  assert.match(body ?? "", /inputmode="numeric"/);
});

test("webapp routes: signing in stores the session", async () => {
  const store = await newStore();
  const { login } = stubLogin({});
  const resp = await createWebappSessionRoutes(
    store,
    login,
  )(post("/webapp-session/login"));
  assert.equal(resp?.status, 302);
  assert.match(resp?.headers.get("location") ?? "", /success=/);
  assert.deepEqual(
    {
      cookie: (await store.load())?.cookie,
      companyId: (await store.load())?.companyId,
    },
    { cookie: "jw_gsid_prod=s", companyId: "company_1" },
  );
});

test("webapp routes: a sign-in that needs a code goes back to the page", async () => {
  const store = await newStore();
  const { login } = stubLogin({
    start: async () => ({ status: "needs-code" }),
  });
  const resp = await createWebappSessionRoutes(
    store,
    login,
  )(post("/webapp-session/login"));
  assert.equal(resp?.status, 302);
  assert.equal(resp?.headers.get("location"), "/webapp-session");
  assert.equal(await store.load(), null);
});

test("webapp routes: a failed sign-in shows its error", async () => {
  const { login } = stubLogin({
    start: async () => {
      throw new LoginError("Justworks sign-in page refused (bot check?)");
    },
  });
  const resp = await createWebappSessionRoutes(
    await newStore(),
    login,
  )(post("/webapp-session/login"));
  assert.match(bannerOf(resp, "error"), /Justworks sign-in page refused/);
});

test("webapp routes: a code that isn't 6 digits is rejected without calling Okta", async () => {
  const { login, codes } = stubLogin({ pending: true });
  const resp = await createWebappSessionRoutes(
    await newStore(),
    login,
  )(post("/webapp-session/code", { code: "12ab" }));
  assert.equal(resp?.status, 400);
  assert.deepEqual(codes, []);
});

test("webapp routes: a good code stores the session", async () => {
  const store = await newStore();
  const { login, codes } = stubLogin({ pending: true });
  const resp = await createWebappSessionRoutes(
    store,
    login,
  )(post("/webapp-session/code", { code: " 123456 " }));
  assert.equal(resp?.status, 302);
  assert.deepEqual(codes, ["123456"]);
  assert.equal((await store.load())?.companyId, "company_1");
});

test("webapp routes: a rejected code shows Okta's message", async () => {
  const store = await newStore();
  const { login } = stubLogin({
    pending: true,
    submitCode: async () => {
      throw new LoginError("Invalid code. Try again.");
    },
  });
  const resp = await createWebappSessionRoutes(
    store,
    login,
  )(post("/webapp-session/code", { code: "000000" }));
  assert.match(bannerOf(resp, "error"), /Invalid code/);
  assert.equal(await store.load(), null);
});

test("webapp routes: without sign-in configured the sign-in routes don't exist", async () => {
  const handler = createWebappSessionRoutes(await newStore());
  assert.equal(await handler(post("/webapp-session/login")), null);
  assert.equal(
    await handler(post("/webapp-session/code", { code: "123456" })),
    null,
  );
});
