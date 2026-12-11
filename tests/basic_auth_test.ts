import assert from "node:assert/strict";
import { test } from "node:test";
import { createBasicAuth, rejectCrossSite } from "../src/basic_auth.ts";

const guard = createBasicAuth("admin", "s3cret");
const get = (path: string, auth?: string) =>
  guard(
    new Request(`http://localhost${path}`, {
      headers: auth
        ? { authorization: `Basic ${Buffer.from(auth).toString("base64")}` }
        : {},
    }),
  );

test("basic auth: no credentials get a 401 asking the browser for them", async () => {
  const res = await get("/");
  assert.equal(res?.status, 401);
  assert.match(res?.headers.get("www-authenticate") ?? "", /^Basic realm=/);
});

test("basic auth: a wrong username or password gets a 401", async () => {
  assert.equal((await get("/", "admin:nope"))?.status, 401);
  assert.equal((await get("/", "root:s3cret"))?.status, 401);
  assert.equal((await get("/sync", "admin"))?.status, 401);
});

test("basic auth: the right credentials pass through to the page", async () => {
  assert.equal(await get("/", "admin:s3cret"), null);
});

test("basic auth: a password containing a colon still works", async () => {
  const g = createBasicAuth("admin", "a:b");
  const res = await g(
    new Request("http://localhost/", {
      headers: {
        authorization: `Basic ${Buffer.from("admin:a:b").toString("base64")}`,
      },
    }),
  );
  assert.equal(res, null);
});

test("basic auth: the Justworks webhook is left to its own signature check", async () => {
  assert.equal(await get("/webhooks/justworks"), null);
});

const post = (path: string, headers: Record<string, string>) =>
  rejectCrossSite(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { host: "sync.example.com", ...headers },
    }),
  );

test("cross-site: a form posted from another site is refused", async () => {
  // Browsers send saved Basic credentials with it, so auth alone can't stop it.
  const res = await post("/sync", { "sec-fetch-site": "cross-site" });
  assert.equal(res?.status, 403);
  assert.equal(
    (await post("/sync", { origin: "https://evil.example" }))?.status,
    403,
  );
});

test("cross-site: the page's own forms and reads pass", async () => {
  assert.equal(await post("/sync", { "sec-fetch-site": "same-origin" }), null);
  assert.equal(
    await post("/sync", { origin: "https://sync.example.com" }),
    null,
  );
  assert.equal(
    await rejectCrossSite(
      new Request("https://sync.example.com/", {
        headers: { "sec-fetch-site": "cross-site" },
      }),
    ),
    null,
  );
});

test("cross-site: the Justworks webhook (no browser headers) passes", async () => {
  assert.equal(await post("/webhooks/justworks", {}), null);
});
