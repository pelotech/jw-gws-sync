import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type HistoryEntry, SyncHistory } from "../src/history.ts";

const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  finishedAt: "2026-12-11T10:00:00.000Z",
  durationMs: 1000,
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

test("history: entries survive a restart, newest first", async () => {
  const path = await tmpPath();
  const first = new SyncHistory(path);
  await first.record(entry());
  await first.record(
    entry({ finishedAt: "2026-12-11T11:00:00.000Z", changes: [] }),
  );

  const after = new SyncHistory(path);
  assert.deepEqual(
    (await after.list()).map((e) => e.finishedAt),
    ["2026-12-11T11:00:00.000Z", "2026-12-11T10:00:00.000Z"],
  );
});

test("history: a run the same as the last one (apart from its time) isn't stored again", async () => {
  const history = new SyncHistory(await tmpPath());
  await history.record(entry());
  await history.record(
    entry({ finishedAt: "2026-12-11T10:15:00.000Z", durationMs: 900 }),
  );
  assert.equal((await history.list()).length, 1);
  await history.record(entry({ errors: ["boom"] }));
  assert.equal((await history.list()).length, 2);
});

test("history: keeps only the newest entries", async () => {
  const history = new SyncHistory(await tmpPath(), 3);
  for (let i = 0; i < 5; i++) {
    await history.record(entry({ durationMs: i, errors: [`e${i}`] }));
  }
  assert.deepEqual(
    (await history.list()).map((e) => e.errors[0]),
    ["e4", "e3", "e2"],
  );
});
