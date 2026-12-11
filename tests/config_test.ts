/** Config loading tests — especially the JW_CLIENT_MODE discriminated requirements. */

import { assertEquals, assertThrows } from "@std/assert";
import { loadConfig } from "../src/config.ts";

/** Base env that satisfies everything except JW-mode-specific vars. */
const baseEnv: Record<string, string> = {
  GOOGLE_SERVICE_ACCOUNT_JSON: "{}",
  GOOGLE_ADMIN_EMAIL: "admin@example.com",
  GOOGLE_DOMAIN: "example.com",
  GOOGLE_CUSTOMER_ID: "C01xyz",
  EMAIL_DOMAIN: "example.com",
  WEBHOOK_SECRET: "whsec",
};

function withEnv(env: Record<string, string>, fn: () => void): void {
  const keys = Object.keys({ ...baseEnv, ...env });
  // Include every env var the schema might read so we start from a clean slate.
  const allKeys = new Set([
    ...keys,
    "JW_CLIENT_ID",
    "JW_CLIENT_SECRET",
    "JW_REDIRECT_URI",
    "JW_BASE_URL",
    "JW_CLIENT_MODE",
    "JW_WEB_BASE_URL",
    "JW_WEB_COOKIE",
    "JW_WEB_CSRF_TOKEN",
    "JW_WEB_COMPANY_ID",
  ]);
  const saved: Record<string, string | undefined> = {};
  for (const k of allKeys) saved[k] = Deno.env.get(k);
  try {
    for (const k of allKeys) Deno.env.delete(k);
    for (const [k, v] of Object.entries({ ...baseEnv, ...env })) {
      Deno.env.set(k, v);
    }
    fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
}

Deno.test("partner mode (default) requires OAuth credentials", () => {
  withEnv(
    {
      JW_CLIENT_ID: "cid",
      JW_CLIENT_SECRET: "csecret",
      JW_REDIRECT_URI: "https://example.com/cb",
    },
    () => {
      const config = loadConfig();
      assertEquals(config.jwClientMode, "partner");
      assertEquals(config.jwClientId, "cid");
    },
  );
});

Deno.test("partner mode fails when JW_CLIENT_ID missing", () => {
  withEnv({ JW_CLIENT_MODE: "partner" }, () => {
    assertThrows(() => loadConfig(), Error, "JW_CLIENT_ID");
  });
});

Deno.test("webapp mode requires only JW_WEB_BASE_URL; session vars are optional seeds", () => {
  withEnv(
    {
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "https://api.payroll.justworks.com",
      // No JW_WEB_COOKIE / JW_WEB_CSRF_TOKEN / JW_WEB_COMPANY_ID
    },
    () => {
      const config = loadConfig();
      assertEquals(config.jwClientMode, "webapp");
      assertEquals(config.jwWebBaseUrl, "https://api.payroll.justworks.com");
      assertEquals(config.jwWebCookie, "");
      assertEquals(config.jwWebCsrfToken, "");
      assertEquals(config.jwWebCompanyId, "");
    },
  );
});

Deno.test("webapp mode accepts env bootstrap seeds when provided", () => {
  withEnv(
    {
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "https://api.payroll.justworks.com",
      JW_WEB_COOKIE: "sess=abc",
      JW_WEB_CSRF_TOKEN: "csrf",
      JW_WEB_COMPANY_ID: "company_01xyz",
    },
    () => {
      const config = loadConfig();
      assertEquals(config.jwWebCookie, "sess=abc");
      assertEquals(config.jwWebCsrfToken, "csrf");
      assertEquals(config.jwWebCompanyId, "company_01xyz");
    },
  );
});

Deno.test("webapp mode fails when JW_WEB_BASE_URL is missing", () => {
  withEnv(
    {
      JW_CLIENT_MODE: "webapp",
      // No JW_WEB_BASE_URL
    },
    () => {
      assertThrows(() => loadConfig(), Error, "JW_WEB_BASE_URL");
    },
  );
});
