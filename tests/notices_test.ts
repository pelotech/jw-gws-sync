import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SentNotices } from "../src/notices.ts";

const day = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test("sent notices survive a restart; ones whose day has passed are dropped", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "notices-")), "notices.json");
  const before = new SentNotices(path);
  await before.load();
  await before.add(`last-day:a:${day(-5)}`);
  await before.add(`last-day:b:${day(2)}`);
  const after = new SentNotices(path);
  await after.load();
  assert.ok(after.has(`last-day:b:${day(2)}`));
  assert.ok(!after.has(`last-day:a:${day(-5)}`));
});
