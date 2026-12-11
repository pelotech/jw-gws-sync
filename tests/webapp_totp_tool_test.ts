import assert from "node:assert/strict";
import { test } from "node:test";
import { totp } from "../src/webapp/totp.ts";
import { TOTP_FUNCTION, TOTP_TOOL } from "../src/webapp/totp_tool.ts";

// The browser function, run here with Node's WebCrypto.
const totpCode = new Function(`${TOTP_FUNCTION}; return totpCode;`)() as (
  key: string,
  now: number,
) => Promise<string>;

// RFC 6238 test key ("12345678901234567890"), spaced and lower-case as Okta may show it.
const KEY = "gezd gnbv gy3t qojq gezd gnbv gy3t qojq";

test("totp tool: the RFC 6238 test vector gives 287082 at 59 s", async () => {
  assert.equal(await totpCode(KEY, 59_000), "287082");
});

test("totp tool: matches the service's own codes", async () => {
  for (const now of [0, 1_111_111_109_000, 1_234_567_890_000, Date.now()]) {
    assert.equal(await totpCode(KEY, now), totp(KEY, now));
  }
});

test("totp tool: a key that isn't base32 is rejected", async () => {
  await assert.rejects(totpCode("not-a-key!", 0));
});

test("totp tool: the key box is never submitted to the server", () => {
  assert.match(TOTP_TOOL, /id="totp-key"/);
  // Not a password field: password managers would save the key or fill one in.
  assert.doesNotMatch(TOTP_TOOL, /type="password"/);
  assert.match(TOTP_TOOL, /autocomplete="off"/);
  assert.doesNotMatch(TOTP_TOOL, /<form[^>]*(action|method)=/);
  assert.doesNotMatch(TOTP_TOOL, /name="/);
});
