import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeCookies, parseSetCookie } from "../src/webapp/cookies.ts";

test("mergeCookies: replaces a same-named pair in place and keeps the rest in order", () => {
  assert.equal(
    mergeCookies("a=1; jw_gsid_prod=old; b=2", [
      "jw_gsid_prod=new; Path=/; Secure; HttpOnly",
    ]),
    "a=1; jw_gsid_prod=new; b=2",
  );
});

test("mergeCookies: adds a new cookie at the end", () => {
  assert.equal(
    mergeCookies("a=1", ["jw_ls_prod=x; Path=/"]),
    "a=1; jw_ls_prod=x",
  );
});

test("mergeCookies: removes a cookie expired by Max-Age=0 or a past Expires", () => {
  assert.equal(
    mergeCookies("a=1; b=2; c=3", [
      "b=; Max-Age=0",
      "c=; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    ]),
    "a=1",
  );
});

test("mergeCookies: values containing '=' survive", () => {
  assert.equal(mergeCookies("", ["t=abc==; Path=/"]), "t=abc==");
});

test("parseSetCookie: name, value, domain and expiry from one Set-Cookie line", () => {
  assert.deepEqual(parseSetCookie("a=1; Path=/; Domain=.Example.com"), {
    name: "a",
    value: "1",
    domain: "example.com",
    expired: false,
  });
  assert.equal(parseSetCookie("a=; Max-Age=0")?.expired, true);
  assert.equal(
    parseSetCookie("a=; Expires=Thu, 01 Jan 1970 00:00:00 GMT")?.expired,
    true,
  );
  assert.equal(parseSetCookie("garbage"), null);
});
