import assert from "node:assert/strict";
import { test } from "node:test";
import { GroupManager } from "../src/groups.ts";

// --- groupEmail() tests ---

test("groupEmail: normalizes department name", () => {
  assert.deepStrictEqual(
    GroupManager.groupEmail("justworks", "Product Engineering", "pelotech.com"),
    "justworks-product-engineering@pelotech.com",
  );
});

test("groupEmail: removes special characters", () => {
  assert.deepStrictEqual(
    GroupManager.groupEmail("justworks", "R&D / Innovation", "example.com"),
    "justworks-rd--innovation@example.com".replace("--", "-"),
  );
});

test("groupEmail: handles single word department", () => {
  assert.deepStrictEqual(
    GroupManager.groupEmail("jw", "Engineering", "example.com"),
    "jw-engineering@example.com",
  );
});

test("groupEmail: handles multiple spaces", () => {
  assert.deepStrictEqual(
    GroupManager.groupEmail("jw", "Customer  Success  Team", "example.com"),
    "jw-customer-success-team@example.com",
  );
});

// --- groupDisplayName() tests ---

test("groupDisplayName: formats correctly", () => {
  assert.deepStrictEqual(
    GroupManager.groupDisplayName("justworks", "Product Engineering"),
    "Justworks Product Engineering",
  );
});

test("groupDisplayName: capitalizes prefix", () => {
  assert.deepStrictEqual(
    GroupManager.groupDisplayName("jw", "Sales"),
    "Jw Sales",
  );
});

test("groupDisplayName: preserves department casing", () => {
  assert.deepStrictEqual(
    GroupManager.groupDisplayName("justworks", "R&D"),
    "Justworks R&D",
  );
});
