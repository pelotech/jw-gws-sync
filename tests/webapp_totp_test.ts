import assert from "node:assert/strict";
import { test } from "node:test";
import { totp } from "../src/webapp/totp.ts";

// base32 of the RFC 6238 SHA-1 seed "12345678901234567890"
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // gitleaks:allow (public RFC 6238 test seed)

test("totp: RFC 6238 SHA-1 vectors, 6-digit", () => {
  assert.equal(totp(RFC_SECRET, 59_000), "287082"); // 94287082
  assert.equal(totp(RFC_SECRET, 1_111_111_109_000), "081804"); // 07081804
  assert.equal(totp(RFC_SECRET, 2_000_000_000_000), "279037"); // 69279037
});

test("totp: spaces, lower case and padding in the setup key are ignored", () => {
  assert.equal(
    totp("gezd gnbv gy3t qojq gezd gnbv gy3t qojq==", 59_000),
    "287082",
  );
});

test("totp: a key that isn't base32 throws", () => {
  assert.throws(() => totp("not-base32!", 0), /base32/);
});
