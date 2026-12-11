/** OAuth routes: state handling, token exchange, status and disconnect. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Config } from "../src/config.ts";
import { createOAuthRoutes } from "../src/oauth/routes.ts";
import { TokenStore } from "../src/oauth/store.ts";

const config = {
  jwBaseUrl: "https://public-api.justworks.com/v1",
  jwClientId: "cid",
  jwClientSecret: "secret",
  jwRedirectUri: "https://sync.example.com/oauth/callback",
} as Config;

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "oauth-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new TokenStore(join(dir, "tokens.json"));
  const routes = createOAuthRoutes(config, store);
  const get = async (path: string, method = "GET") => {
    const res = await routes(
      new Request(`http://localhost${path}`, { method }),
    );
    assert.ok(res);
    return res;
  };
  /** Start the flow and return the state the authorize redirect carries. */
  const authorize = async () => {
    const res = await get("/oauth/authorize");
    const location = new URL(res.headers.get("location") ?? "");
    assert.equal(location.origin, "https://payroll.justworks.com");
    assert.equal(location.searchParams.get("client_id"), "cid");
    assert.equal(
      location.searchParams.get("redirect_uri"),
      config.jwRedirectUri,
    );
    return location.searchParams.get("state") ?? "";
  };
  return { store, get, authorize };
}

function stubTokenEndpoint(t: TestContext, ok = true) {
  return t.mock.method(globalThis, "fetch", async () =>
    ok
      ? Response.json({ access_token: "a", refresh_token: "r", expires_in: 60 })
      : new Response("bad code", { status: 400 }),
  );
}

test("callback with a fresh state exchanges the code and saves tokens", async (t) => {
  const { store, get, authorize } = await setup(t);
  const fetchMock = stubTokenEndpoint(t);
  const state = await authorize();
  const res = await get(`/oauth/callback?code=c1&state=${state}`);
  assert.equal(res.status, 302);
  assert.match(res.headers.get("location") ?? "", /^\/oauth\?success=/);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal((await store.load())?.refreshToken, "r");
});

test("a state is accepted only once", async (t) => {
  const { get, authorize } = await setup(t);
  const fetchMock = stubTokenEndpoint(t);
  const state = await authorize();
  await get(`/oauth/callback?code=c1&state=${state}`);
  const again = await get(`/oauth/callback?code=c1&state=${state}`);
  assert.match(again.headers.get("location") ?? "", /error=Invalid\+state/);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("an unknown state is rejected without a token request", async (t) => {
  const { store, get } = await setup(t);
  const fetchMock = stubTokenEndpoint(t);
  const res = await get("/oauth/callback?code=c1&state=forged");
  assert.match(res.headers.get("location") ?? "", /error=Invalid\+state/);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(await store.load(), null);
});

test("an expired state is rejected", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { get, authorize } = await setup(t);
  const fetchMock = stubTokenEndpoint(t);
  const state = await authorize();
  t.mock.timers.tick(10 * 60 * 1000 + 1);
  const res = await get(`/oauth/callback?code=c1&state=${state}`);
  assert.match(res.headers.get("location") ?? "", /error=Invalid\+state/);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("a failed token exchange saves nothing", async (t) => {
  const { store, get, authorize } = await setup(t);
  stubTokenEndpoint(t, false);
  const state = await authorize();
  const res = await get(`/oauth/callback?code=bad&state=${state}`);
  assert.match(res.headers.get("location") ?? "", /error=Token\+exchange/);
  assert.equal(await store.load(), null);
});

test("status reports connected while tokens are stored, even with an expired access token", async (t) => {
  const { store, get } = await setup(t);
  assert.deepEqual(await (await get("/oauth/status")).json(), {
    connected: false,
  });
  await store.save({ accessToken: "a", refreshToken: "r", expiresAt: 1 });
  const status = (await (await get("/oauth/status")).json()) as {
    connected: boolean;
  };
  assert.equal(status.connected, true);
});

test("disconnect removes the stored tokens", async (t) => {
  const { store, get } = await setup(t);
  await store.save({ accessToken: "a", refreshToken: "r", expiresAt: 1 });
  const res = await get("/oauth/disconnect", "POST");
  assert.match(res.headers.get("location") ?? "", /^\/oauth\?success=/);
  assert.equal(await store.load(), null);
});

test("the admin page shows connection state without client-side fetching", async (t) => {
  const { store, get } = await setup(t);
  assert.match(await (await get("/oauth")).text(), /Not connected/);
  await store.save({ accessToken: "a", refreshToken: "r", expiresAt: 1 });
  const html = await (await get("/oauth?error=%3Cb%3E")).text();
  assert.match(html, /Connected\./);
  assert.match(html, /&lt;b&gt;/);
  assert.doesNotMatch(html, /<script/);
});
