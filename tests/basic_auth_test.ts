import assert from "node:assert/strict";
import { test } from "node:test";
import { createBasicAuth } from "../src/basic_auth.ts";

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
