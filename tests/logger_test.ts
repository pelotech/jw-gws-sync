import assert from "node:assert/strict";
import { test } from "node:test";
import { logger, recentLogs } from "../src/logger.ts";

test("the logger keeps the latest 200 lines for the admin page", (t) => {
  t.mock.method(console, "log", () => {});
  for (let i = 0; i < 250; i++) logger.info(`line ${i}`, { i });
  const logs = recentLogs();
  assert.equal(logs.length, 200);
  assert.equal(logs[0].message, "line 50");
  assert.deepEqual(logs.at(-1), {
    timestamp: logs.at(-1)?.timestamp,
    level: "info",
    message: "line 249",
    data: { i: 249 },
  });
});
