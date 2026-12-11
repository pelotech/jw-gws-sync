import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { configTable, withConfigTable } from "../scripts/config-docs.ts";

test("configuration.md lists every variable as the schema defines it (npm run docs:config)", () => {
  const doc = readFileSync(
    new URL("../docs/configuration.md", import.meta.url),
    "utf8",
  );
  assert.equal(doc, withConfigTable(doc));
  assert.match(configTable(), /\| `DRY_RUN` +\| `true` +\|/);
  assert.match(configTable(), /\| `GOOGLE_DOMAIN` +\| required +\|/);
});
