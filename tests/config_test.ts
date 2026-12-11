/** Config loading tests — especially the JW_CLIENT_MODE discriminated requirements. */

import assert from "node:assert/strict";
import { test } from "node:test";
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
  for (const k of allKeys) saved[k] = process.env[k];
  try {
    for (const k of allKeys) delete process.env[k];
    for (const [k, v] of Object.entries({ ...baseEnv, ...env })) {
      process.env[k] = v;
    }
    fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("partner mode (default) requires OAuth credentials", () => {
  withEnv(
    {
      JW_CLIENT_ID: "cid",
      JW_CLIENT_SECRET: "csecret",
      JW_REDIRECT_URI: "https://example.com/cb",
    },
    () => {
      const config = loadConfig();
      assert.deepStrictEqual(config.jwClientMode, "partner");
      assert.deepStrictEqual(config.jwClientId, "cid");
    },
  );
});

test("partner mode fails when JW_CLIENT_ID missing", () => {
  withEnv({ JW_CLIENT_MODE: "partner" }, () => {
    assert.throws(() => loadConfig(), { message: /JW_CLIENT_ID/ });
  });
});

test("webapp mode requires only JW_WEB_BASE_URL; session vars are optional seeds", () => {
  withEnv(
    {
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "https://api.payroll.justworks.com",
      // No JW_WEB_COOKIE / JW_WEB_CSRF_TOKEN / JW_WEB_COMPANY_ID
    },
    () => {
      const config = loadConfig();
      assert.deepStrictEqual(config.jwClientMode, "webapp");
      assert.deepStrictEqual(
        config.jwWebBaseUrl,
        "https://api.payroll.justworks.com",
      );
      assert.deepStrictEqual(config.jwWebCookie, "");
      assert.deepStrictEqual(config.jwWebCsrfToken, "");
      assert.deepStrictEqual(config.jwWebCompanyId, "");
    },
  );
});

test("webapp mode accepts env bootstrap seeds when provided", () => {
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
      assert.deepStrictEqual(config.jwWebCookie, "sess=abc");
      assert.deepStrictEqual(config.jwWebCsrfToken, "csrf");
      assert.deepStrictEqual(config.jwWebCompanyId, "company_01xyz");
    },
  );
});

test("webapp mode fails when JW_WEB_BASE_URL is missing", () => {
  withEnv(
    {
      JW_CLIENT_MODE: "webapp",
      // No JW_WEB_BASE_URL
    },
    () => {
      assert.throws(() => loadConfig(), { message: /JW_WEB_BASE_URL/ });
    },
  );
});

test("missing required var is reported as Required with its env name", () => {
  withEnv(
    {
      JW_CLIENT_ID: "id",
      JW_CLIENT_SECRET: "s",
      JW_REDIRECT_URI: "r",
      GOOGLE_DOMAIN: "",
    },
    () => {
      assert.throws(
        () => loadConfig(),
        (e) =>
          e instanceof Error &&
          /\n {2}GOOGLE_DOMAIN: Required$/m.test(e.message),
      );
    },
  );
});

test("defaults, coercion and boolean transforms", () => {
  withEnv(
    {
      JW_CLIENT_ID: "id",
      JW_CLIENT_SECRET: "s",
      JW_REDIRECT_URI: "r",
      SYNC_INTERVAL_MINUTES: "15",
      SYNC_INCLUDE_NO_DEPARTMENT: "false",
      // blank = unset, so defaults apply even if the shell (.env via direnv) sets them
      JW_CLIENT_MODE: "",
      DRY_RUN: "",
      PORT: "",
      MAX_DELETES_PER_SYNC: "",
      JW_BASE_URL: "",
    },
    () => {
      const cfg = loadConfig();
      assert.equal(cfg.jwClientMode, "partner");
      assert.equal(cfg.syncIntervalMinutes, 15);
      assert.equal(cfg.dryRun, false);
      assert.equal(cfg.syncIncludeNoDepartment, false);
      assert.equal(cfg.port, 8080);
      assert.equal(cfg.maxDeletesPerSync, 10);
      assert.equal(cfg.jwBaseUrl, "https://public-api.justworks.com/v1");
    },
  );
});

test("invalid number is reported with its env name", () => {
  withEnv(
    {
      JW_CLIENT_ID: "id",
      JW_CLIENT_SECRET: "s",
      JW_REDIRECT_URI: "r",
      PORT: "abc",
    },
    () => {
      assert.throws(
        () => loadConfig(),
        (e) => e instanceof Error && /\n {2}PORT: /.test(e.message),
      );
    },
  );
});
