import assert from "node:assert/strict";
import { mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebappSessionStore } from "../src/webapp/store.ts";

async function tmpPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "jw-webapp-session-test-"));
  return `${dir}/session.json`;
}

test("WebappSessionStore: load returns null when file missing", async () => {
  const store = new WebappSessionStore(await tmpPath());
  const session = await store.load();
  assert.deepStrictEqual(session, null);
});

test("WebappSessionStore: save then load round-trips", async () => {
  const store = new WebappSessionStore(await tmpPath());
  const now = Date.now();
  await store.save({
    cookie: "_jw_session=abc",
    companyId: "company-9",
  });
  const loaded = await store.load();
  assert.deepStrictEqual(loaded?.cookie, "_jw_session=abc");
  assert.deepStrictEqual(loaded?.companyId, "company-9");
  // savedAt is set by save()
  if (loaded?.savedAt === undefined || loaded.savedAt < now) {
    throw new Error(`expected savedAt >= ${now}, got ${loaded?.savedAt}`);
  }
});

test("WebappSessionStore: save writes file with 0600 perms", async () => {
  const path = await tmpPath();
  const store = new WebappSessionStore(path);
  await store.save({ cookie: "c", companyId: "id" });
  const info = await stat(path);
  // On unix, mode & 0o777
  const mode = info.mode ?? 0;
  assert.deepStrictEqual(mode & 0o777, 0o600);
});

test("WebappSessionStore: load returns null when required field missing", async () => {
  const path = await tmpPath();
  const store = new WebappSessionStore(path);
  await writeFile(
    path,
    JSON.stringify({ cookie: "c" /* missing companyId */ }),
  );
  const loaded = await store.load();
  assert.deepStrictEqual(loaded, null);
});

test("WebappSessionStore: clear removes file", async () => {
  const path = await tmpPath();
  const store = new WebappSessionStore(path);
  await store.save({ cookie: "c", companyId: "id" });
  await store.clear();
  assert.deepStrictEqual(await store.load(), null);
});

test("WebappSessionStore: clear is a no-op when file missing", async () => {
  const store = new WebappSessionStore(await tmpPath());
  // Should not throw
  await store.clear();
});

test("WebappSessionStore: two saves at once both succeed", async () => {
  // e.g. a cookie rotation landing while an admin signs in.
  const store = new WebappSessionStore(await tmpPath());
  await Promise.all([
    store.save({ cookie: "a=1", companyId: "c" }),
    store.save({ cookie: "a=2", companyId: "c" }),
  ]);
  assert.match((await store.load())?.cookie ?? "", /^a=[12]$/);
});
