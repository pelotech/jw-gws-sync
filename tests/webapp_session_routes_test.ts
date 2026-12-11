import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LoginError } from "../src/webapp/login.ts";
import {
  createWebappSessionRoutes,
  signInUnattended,
} from "../src/webapp/routes.ts";
import { WebappSessionStore } from "../src/webapp/store.ts";

/** A sign-in for tests that don't use it. */
const anyLogin = stubLogin({}).login;

async function newStore(): Promise<WebappSessionStore> {
  const dir = await mkdtemp(join(tmpdir(), "jw-webapp-routes-test-"));
  return new WebappSessionStore(`${dir}/session.json`);
}

test("webapp routes: GET / shows the admin page with sign-in", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store, anyLogin);
  const resp = await handler(
    new Request("http://localhost/", { method: "GET" }),
  );
  assert.deepStrictEqual(resp?.status, 200);
  assert.deepStrictEqual(
    resp?.headers.get("content-type"),
    "text/html; charset=utf-8",
  );
  assert.ok(resp);
  const body = await resp.text();
  assert.match(body, /action="\/webapp-session\/login"/);
  assert.doesNotMatch(body, /webapp-session\/save|name="cookie"/);
  assert.match(body, /pelotech/);
  assert.match(body, /Webapp/);
  assert.match(body, /Dry run/);
  assert.match(body, /No session/);
});

test("webapp routes: POST /webapp-session/clear removes session", async () => {
  const store = await newStore();
  await store.save({
    cookie: "c",
    companyId: "id",
  });
  const handler = createWebappSessionRoutes(store, anyLogin);
  const resp = await handler(
    new Request("http://localhost/webapp-session/clear", { method: "POST" }),
  );
  assert.deepStrictEqual(resp?.status, 302);
  assert.deepStrictEqual(await store.load(), null);
});

test("webapp routes: the old page paths are gone", async () => {
  const handler = createWebappSessionRoutes(await newStore(), anyLogin);
  for (const path of ["/webapp-session", "/webapp-session/status"]) {
    assert.equal(await handler(new Request(`http://localhost${path}`)), null);
  }
  // Pasting a session was removed: signing in is the only way.
  assert.equal(
    await handler(
      post("/webapp-session/save", { cookie: "c", companyId: "x" }),
    ),
    null,
  );
});

test("webapp routes: a stored session shows when it was saved, never its values", async () => {
  const store = await newStore();
  await store.save({ cookie: "super-secret-cookie", companyId: "company-id" });
  const body = await (
    await createWebappSessionRoutes(
      store,
      anyLogin,
    )(new Request("http://localhost/"))
  )?.text();
  assert.match(body ?? "", /Signed in/);
  assert.doesNotMatch(body ?? "", /super-secret-cookie|company-id/);
});

test("webapp routes: returns null for non-matching paths", async () => {
  const store = await newStore();
  const handler = createWebappSessionRoutes(store, anyLogin);
  const resp = await handler(
    new Request("http://localhost/other", { method: "GET" }),
  );
  assert.deepStrictEqual(resp, null);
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

test("webapp routes: a sign-in waiting for a code shows the code form", async () => {
  const { login } = stubLogin({ pending: true });
  const body = await (
    await createWebappSessionRoutes(
      await newStore(),
      login,
    )(new Request("http://localhost/"))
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
  assert.equal(resp?.headers.get("location"), "/");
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

const quiet = { error: () => {}, warn: () => {} };

test("unattended sign-in stores the session when no code is needed", async () => {
  const store = await newStore();
  const { login } = stubLogin({});
  assert.equal(await signInUnattended(login, store, quiet), true);
  assert.equal((await store.load())?.companyId, "company_1");
});

test("unattended sign-in that needs a code leaves it for the admin page", async () => {
  const store = await newStore();
  const { login } = stubLogin({
    start: async () => ({ status: "needs-code" }),
  });
  assert.equal(await signInUnattended(login, store, quiet), false);
  assert.equal(await store.load(), null);
});

test("unattended sign-in doesn't replace a sign-in waiting for a code", async () => {
  let started = 0;
  const { login } = stubLogin({
    pending: true,
    start: async () => {
      started++;
      return { status: "needs-code" };
    },
  });
  assert.equal(await signInUnattended(login, await newStore(), quiet), false);
  assert.equal(started, 0);
});

test("unattended sign-in that fails returns false", async () => {
  const { login } = stubLogin({
    start: async () => {
      throw new LoginError("Okta sign-in step failed (500)");
    },
  });
  assert.equal(await signInUnattended(login, await newStore(), quiet), false);
});

test("webapp routes: the page shows the details it is given", async () => {
  const handler = createWebappSessionRoutes(
    await newStore(),
    anyLogin,
    true,
    () => "<section>DETAILS</section>",
  );
  const body = await (await handler(new Request("http://localhost/")))?.text();
  assert.match(body ?? "", /<section>DETAILS<\/section>/);
});

test("webapp routes: the page has the authenticator code helper", async () => {
  const body = await (
    await createWebappSessionRoutes(
      await newStore(),
      anyLogin,
    )(new Request("http://localhost/"))
  )?.text();
  assert.match(body ?? "", /Get an authenticator code/);
});

test("webapp routes: the page loads nothing from other sites", async () => {
  const body =
    (await (
      await createWebappSessionRoutes(
        await newStore(),
        anyLogin,
      )(new Request("http://localhost/"))
    )?.text()) ?? "";
  // Plain links to the docs are fine: they load nothing.
  assert.doesNotMatch(
    body,
    /<link[^>]*href="https?:|src="https?:|url\(\s*["']?https?:|@import/,
  );
});

test("webapp routes: a bot check says what to do next", async () => {
  const { login } = stubLogin({
    start: async () => {
      throw new LoginError("Justworks sign-in page refused (bot check?)");
    },
  });
  const resp = await createWebappSessionRoutes(
    await newStore(),
    login,
  )(post("/webapp-session/login"));
  assert.match(bannerOf(resp, "error"), /Wait and try again/);
});

test("webapp routes: dry run says how to go live; the code prompt says how long it lasts", async () => {
  const page = async (pending: boolean) =>
    (
      await createWebappSessionRoutes(
        await newStore(),
        stubLogin({ pending }).login,
      )(new Request("http://localhost/"))
    )?.text();
  assert.match((await page(false)) ?? "", /DRY_RUN.*redeploy/);
  assert.match((await page(true)) ?? "", /5 minutes/);
});
