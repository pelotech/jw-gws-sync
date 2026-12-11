import { assertEquals, assertRejects } from "@std/assert";
import { WebappSessionStore } from "../src/webapp/store.ts";

async function tmpPath(): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix: "jw-webapp-session-test-" });
  return `${dir}/session.json`;
}

Deno.test("WebappSessionStore: load returns null when file missing", async () => {
  const store = new WebappSessionStore(await tmpPath());
  const session = await store.load();
  assertEquals(session, null);
});

Deno.test("WebappSessionStore: save then load round-trips", async () => {
  const store = new WebappSessionStore(await tmpPath());
  const now = Date.now();
  await store.save({
    cookie: "_jw_session=abc",
    csrfToken: "csrf-123",
    companyId: "company-9",
  });
  const loaded = await store.load();
  assertEquals(loaded?.cookie, "_jw_session=abc");
  assertEquals(loaded?.csrfToken, "csrf-123");
  assertEquals(loaded?.companyId, "company-9");
  // savedAt is set by save()
  if (loaded?.savedAt === undefined || loaded.savedAt < now) {
    throw new Error(`expected savedAt >= ${now}, got ${loaded?.savedAt}`);
  }
});

Deno.test("WebappSessionStore: save writes file with 0600 perms", async () => {
  const path = await tmpPath();
  const store = new WebappSessionStore(path);
  await store.save({ cookie: "c", csrfToken: "t", companyId: "id" });
  const info = await Deno.stat(path);
  // On unix, mode & 0o777
  const mode = info.mode ?? 0;
  assertEquals(mode & 0o777, 0o600);
});

Deno.test("WebappSessionStore: load returns null when required field missing", async () => {
  const path = await tmpPath();
  const store = new WebappSessionStore(path);
  await Deno.writeTextFile(
    path,
    JSON.stringify({ cookie: "c", csrfToken: "t" /* missing companyId */ }),
  );
  const loaded = await store.load();
  assertEquals(loaded, null);
});

Deno.test("WebappSessionStore: clear removes file", async () => {
  const path = await tmpPath();
  const store = new WebappSessionStore(path);
  await store.save({ cookie: "c", csrfToken: "t", companyId: "id" });
  await store.clear();
  assertEquals(await store.load(), null);
});

Deno.test("WebappSessionStore: clear is a no-op when file missing", async () => {
  const store = new WebappSessionStore(await tmpPath());
  // Should not throw
  await store.clear();
});

Deno.test("WebappSessionStore: hasSession reflects presence", async () => {
  const store = new WebappSessionStore(await tmpPath());
  assertEquals(await store.hasSession(), false);
  await store.save({ cookie: "c", csrfToken: "t", companyId: "id" });
  assertEquals(await store.hasSession(), true);
  await store.clear();
  assertEquals(await store.hasSession(), false);
});

Deno.test("WebappSessionStore: save rejects empty cookie", async () => {
  const store = new WebappSessionStore(await tmpPath());
  await assertRejects(
    () => store.save({ cookie: "", csrfToken: "t", companyId: "id" }),
    Error,
    "cookie",
  );
});

Deno.test("WebappSessionStore: save rejects empty csrfToken", async () => {
  const store = new WebappSessionStore(await tmpPath());
  await assertRejects(
    () => store.save({ cookie: "c", csrfToken: "", companyId: "id" }),
    Error,
    "csrfToken",
  );
});

Deno.test("WebappSessionStore: save rejects empty companyId", async () => {
  const store = new WebappSessionStore(await tmpPath());
  await assertRejects(
    () => store.save({ cookie: "c", csrfToken: "t", companyId: "" }),
    Error,
    "companyId",
  );
});
