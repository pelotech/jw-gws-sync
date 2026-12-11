import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type HistoryEntry, SyncHistory } from "../src/history.ts";

const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  finishedAt: "2026-12-11T10:00:00.000Z",
  dryRun: false,
  summary: {
    created: 0,
    updated: 1,
    suspended: 0,
    skipped: 0,
    unchanged: 3,
    errored: 0,
  },
  changes: [{ type: "UPDATE", email: "ann@example.com", fields: ["jobTitle"] }],
  errors: [],
  ...over,
});

const tmpPath = async () =>
  join(await mkdtemp(join(tmpdir(), "history-")), "history.json");

const loaded = async (path: string, limit?: number) => {
  const history = new SyncHistory(path, limit);
  await history.load();
  return history;
};

test("history: entries survive a restart, newest first", async () => {
  const path = await tmpPath();
  const first = await loaded(path);
  await first.record(entry());
  await first.record(
    entry({ finishedAt: "2026-12-11T11:00:00.000Z", changes: [] }),
  );

  const after = await loaded(path);
  assert.deepEqual(
    after.recent().map((e) => e.finishedAt),
    ["2026-12-11T11:00:00.000Z", "2026-12-11T10:00:00.000Z"],
  );
});

test("history: a run the same as the last one (apart from its time) isn't stored again", async () => {
  const history = await loaded(await tmpPath());
  await history.record(entry());
  await history.record(entry({ finishedAt: "2026-12-11T10:15:00.000Z" }));
  assert.equal(history.recent().length, 1);
  await history.record(entry({ errors: ["boom"] }));
  assert.equal(history.recent().length, 2);
});

test("history: keeps only the newest entries", async () => {
  const history = await loaded(await tmpPath(), 3);
  for (let i = 0; i < 5; i++) {
    await history.record(entry({ errors: [`e${i}`] }));
  }
  assert.deepEqual(
    history.recent().map((e) => e.errors[0]),
    ["e4", "e3", "e2"],
  );
});

test("history: a file that won't parse starts a new history instead of stopping it", async () => {
  const path = await tmpPath();
  await writeFile(path, "{not json");
  const history = await loaded(path);
  assert.deepEqual(history.recent(), []);
  await history.record(entry());
  assert.equal((await loaded(path)).recent().length, 1);
});
