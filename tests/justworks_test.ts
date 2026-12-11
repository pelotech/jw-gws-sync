/** Justworks Partner API client: token refresh, 401 recovery and pagination against a stubbed fetch. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { retryPolicy } from "../src/clients/http.ts";
import {
  JustworksPartnerClient,
  requestTokens,
} from "../src/clients/justworks.ts";
import type { Config } from "../src/config.ts";
import { TokenStore } from "../src/oauth/store.ts";

retryPolicy.baseDelayMs = 0;

const config = {
  jwBaseUrl: "https://public-api.justworks.com/v1",
  jwClientId: "cid",
  jwClientSecret: "secret",
} as Config;
const silent = { info() {}, warn() {}, error() {} };
const HOUR = 3600 * 1000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

async function tokenStore(t: TestContext, expiresAt: number) {
  const dir = await mkdtemp(join(tmpdir(), "jw-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new TokenStore(join(dir, "tokens.json"));
  await store.save({ accessToken: "old", refreshToken: "r1", expiresAt });
  return store;
}

/** Stub fetch; `respond` gets each request's URL, auth header and form body. */
function stubFetch(
  t: TestContext,
  respond: (url: URL, auth: string, form: URLSearchParams) => Response,
) {
  const urls: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      urls.push(url.href);
      const auth =
        (init.headers as Record<string, string> | undefined)?.Authorization ??
        "";
      return respond(url, auth, new URLSearchParams(String(init.body ?? "")));
    },
  );
  return urls;
}

test("an expired access token is refreshed and saved before the request", async (t) => {
  const store = await tokenStore(t, Date.now() - 1000);
  stubFetch(t, (url, auth, form) => {
    if (url.pathname === "/oauth/token") {
      assert.equal(form.get("grant_type"), "refresh_token");
      assert.equal(form.get("refresh_token"), "r1");
      // No refresh_token in the response: the old one must be kept.
      return json({ access_token: "new", expires_in: 3600 });
    }
    assert.equal(auth, "Bearer new");
    return json({ id: "m1" });
  });
  const jw = new JustworksPartnerClient(config, store, silent);
  assert.equal((await jw.getMember("m1")).id, "m1");
  const saved = await store.load();
  assert.equal(saved?.accessToken, "new");
  assert.equal(saved?.refreshToken, "r1");
});

test("a 401 refreshes once and retries the request", async (t) => {
  const store = await tokenStore(t, Date.now() + HOUR);
  const urls = stubFetch(t, (url, auth) => {
    if (url.pathname === "/oauth/token") {
      return json({ access_token: "new", refresh_token: "r2", expires_in: 1 });
    }
    return auth === "Bearer new" ? json({ id: "m1" }) : json({}, 401);
  });
  const jw = new JustworksPartnerClient(config, store, silent);
  assert.equal((await jw.getMember("m1")).id, "m1");
  assert.equal(urls.length, 3);
  assert.equal((await store.load())?.refreshToken, "r2");
});

test("no stored tokens: a clear error, no request", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "jw-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const urls = stubFetch(t, () => json({}));
  const jw = new JustworksPartnerClient(
    config,
    new TokenStore(join(dir, "none.json")),
    silent,
  );
  await assert.rejects(jw.getMember("m1"), /OAuth flow has not been completed/);
  assert.equal(urls.length, 0);
});

test("listCurrentMembers: pages through active, then on-leave members", async (t) => {
  const store = await tokenStore(t, Date.now() + HOUR);
  const urls = stubFetch(t, (url) => {
    const status = url.searchParams.get("employment_status");
    const cursor = url.searchParams.get("cursor");
    if (status === "ACTIVE" && !cursor) {
      return json({
        data: [{ id: "a1", employment_status: "ACTIVE" }],
        pagination: { next_cursor: "c2" },
      });
    }
    if (status === "ACTIVE") {
      return json({
        data: [{ id: "a2", employment_status: "ACTIVE" }],
        pagination: {},
      });
    }
    return json({
      data: [{ id: "l1", employment_status: "ON_LEAVE" }],
      pagination: {},
    });
  });
  const jw = new JustworksPartnerClient(config, store, silent);
  const members = await jw.listCurrentMembers();
  assert.deepEqual(
    members.map((m) => m.id),
    ["a1", "a2", "l1"],
  );
  assert.equal(urls.length, 3);
});

test("getMember encodes the id into the path", async (t) => {
  const store = await tokenStore(t, Date.now() + HOUR);
  const urls = stubFetch(t, () => json({ id: "x" }));
  await new JustworksPartnerClient(config, store, silent).getMember("a/../b");
  assert.equal(
    urls[0],
    "https://public-api.justworks.com/v1/members/a%2F..%2Fb",
  );
});

test("requestTokens posts to the token URL derived from JW_BASE_URL", async (t) => {
  const urls = stubFetch(t, (_url, _auth, form) => {
    assert.equal(form.get("client_id"), "cid");
    assert.equal(form.get("code"), "abc");
    return json({ access_token: "a", refresh_token: "r", expires_in: 60 });
  });
  const tokens = await requestTokens(
    { ...config, jwBaseUrl: "https://sandbox.justworks.test/v1" },
    { grant_type: "authorization_code", code: "abc" },
  );
  assert.equal(urls[0], "https://sandbox.justworks.test/oauth/token");
  assert.equal(tokens.refreshToken, "r");
});

test("requestTokens rejects a response without a refresh token on code exchange", async (t) => {
  stubFetch(t, () => json({ access_token: "a", expires_in: 60 }));
  await assert.rejects(
    requestTokens(config, { grant_type: "authorization_code", code: "abc" }),
    /missing fields/,
  );
});

test("listCurrentMembers: a member in both lists, or with another status, is not duplicated or kept", async (t) => {
  const store = await tokenStore(t, Date.now() + HOUR);
  stubFetch(t, (url) =>
    url.searchParams.get("employment_status") === "ACTIVE"
      ? json({
          data: [
            { id: "a1", employment_status: "ACTIVE" },
            { id: "x", employment_status: "TERMINATED" },
          ],
          pagination: {},
        })
      : json({
          data: [{ id: "a1", employment_status: "ON_LEAVE" }],
          pagination: {},
        }),
  );
  const members = await new JustworksPartnerClient(
    config,
    store,
    silent,
  ).listCurrentMembers();
  assert.deepEqual(
    members.map((m) => m.id),
    ["a1"],
  );
});
