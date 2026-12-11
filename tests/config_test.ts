/** Config loading tests — especially the JW_CLIENT_MODE discriminated requirements. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG_ENV_VARS, loadConfig } from "../src/config.ts";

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
  // Start from a clean slate: every var the config reads, even if the shell (.env via direnv) sets it.
  const allKeys = new Set(CONFIG_ENV_VARS);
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

test("webapp mode needs nothing beyond the Google settings", () => {
  withEnv(
    {
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "https://api.payroll.justworks.com",
      // No JW_WEB_COMPANY_ID
    },
    () => {
      const config = loadConfig();
      assert.deepStrictEqual(config.jwClientMode, "webapp");
      assert.deepStrictEqual(
        config.jwWebBaseUrl,
        "https://api.payroll.justworks.com",
      );
      assert.deepStrictEqual(config.jwWebCompanyId, "");
      assert.deepStrictEqual(config.jwWebUsername, "");
      assert.deepStrictEqual(config.jwWebPassword, "");
      assert.deepStrictEqual(config.jwWebTotpSecret, "");
    },
  );
});

test("webapp mode accepts a company ID", () => {
  withEnv(
    {
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "https://api.payroll.justworks.com",
      JW_WEB_COMPANY_ID: "company_01xyz",
    },
    () => {
      const config = loadConfig();
      assert.deepStrictEqual(config.jwWebCompanyId, "company_01xyz");
    },
  );
});

test("webapp mode defaults the API to api.payroll.justworks.com", () => {
  const cfg = loadConfig({ ...baseEnv, JW_CLIENT_MODE: "webapp" });
  assert.equal(cfg.jwWebBaseUrl, "https://api.payroll.justworks.com");
});

test("loadConfig reads the env it is given, not the process's", () => {
  const cfg = loadConfig({
    ...baseEnv,
    JW_CLIENT_MODE: "webapp",
    DATA_DIR: "./.local",
  });
  assert.equal(cfg.dataDir, "./.local");
  assert.equal(
    loadConfig({ ...baseEnv, JW_CLIENT_MODE: "webapp" }).dataDir,
    "/data",
  );
});

test("booleans accept true/false, 1/0 and yes/no", () => {
  const env = { ...baseEnv, JW_CLIENT_MODE: "webapp" };
  assert.equal(loadConfig({ ...env, DRY_RUN: "no" }).dryRun, false);
  assert.equal(loadConfig({ ...env, DRY_RUN: "0" }).dryRun, false);
  assert.equal(loadConfig({ ...env, DRY_RUN: "yes" }).dryRun, true);
  assert.equal(
    loadConfig({ ...env, SYNC_INCLUDE_NO_DEPARTMENT: "1" })
      .syncIncludeNoDepartment,
    true,
  );
  assert.throws(() => loadConfig({ ...env, DRY_RUN: "maybe" }), /DRY_RUN/);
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
    },
    () => {
      const cfg = loadConfig();
      assert.equal(cfg.jwClientMode, "partner");
      assert.equal(cfg.syncIntervalMinutes, 15);
      assert.equal(cfg.dryRun, true); // writes need an explicit DRY_RUN=false
      assert.equal(cfg.syncIncludeNoDepartment, false);
      assert.equal(cfg.port, 8080);
      assert.equal(cfg.maxDeletesPerSync, 10);
      assert.equal(cfg.rateLimitDelayMs, 100);
      assert.equal(cfg.groupPrefix, "justworks");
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

test("env var names: every config key maps to its documented name", () => {
  assert.deepStrictEqual([...CONFIG_ENV_VARS].sort(), [
    "ADMIN_PASSWORD",
    "ADMIN_USERNAME",
    "DATA_DIR",
    "DEFAULT_ORG_UNIT_PATH",
    "DRY_RUN",
    "EMAIL_DOMAIN",
    "GOOGLE_ADMIN_EMAIL",
    "GOOGLE_CUSTOMER_ID",
    "GOOGLE_DOMAIN",
    "GOOGLE_SERVICE_ACCOUNT_JSON",
    "GROUP_PREFIX",
    "JW_BASE_URL",
    "JW_CLIENT_ID",
    "JW_CLIENT_MODE",
    "JW_CLIENT_SECRET",
    "JW_REDIRECT_URI",
    "JW_WEB_BASE_URL",
    "JW_WEB_COMPANY_ID",
    "JW_WEB_PASSWORD",
    "JW_WEB_TOTP_SECRET",
    "JW_WEB_USERNAME",
    "MAX_DELETES_PER_SYNC",
    "PORT",
    "PROTECTED_GROUP",
    "RATE_LIMIT_DELAY_MS",
    "SYNC_DEPARTMENT",
    "SYNC_DEPARTMENTS",
    "SYNC_INCLUDE_NO_DEPARTMENT",
    "SYNC_INTERVAL_MINUTES",
    "SYNC_JOB_TITLE",
    "SYNC_NAME",
    "SYNC_ORG_UNIT",
    "SYNC_RECOVERY_EMAIL",
    "SYNC_WORK_PHONE",
    "WEBHOOK_SECRET",
  ]);
});

test("WEBHOOK_SECRET is required in partner mode only", () => {
  const partner = {
    JW_CLIENT_ID: "id",
    JW_CLIENT_SECRET: "s",
    JW_REDIRECT_URI: "r",
    WEBHOOK_SECRET: "",
  };
  withEnv(partner, () => {
    assert.throws(() => loadConfig(), { message: /WEBHOOK_SECRET/ });
  });
  withEnv(
    {
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "https://api.payroll.justworks.com",
      WEBHOOK_SECRET: "",
    },
    () => assert.equal(loadConfig().webhookSecret, ""),
  );
});

test("SYNC_DEPARTMENTS is parsed once into a lowercase set", () => {
  const partner = {
    JW_CLIENT_ID: "id",
    JW_CLIENT_SECRET: "s",
    JW_REDIRECT_URI: "r",
  };
  withEnv({ ...partner, SYNC_DEPARTMENTS: " Engineering, Sales " }, () => {
    assert.deepStrictEqual(
      loadConfig().syncDepartments,
      new Set(["engineering", "sales"]),
    );
  });
  withEnv(partner, () => assert.equal(loadConfig().syncDepartments, "*"));
});

test("field settings default to Justworks owning names, titles and departments only", () => {
  withEnv(
    {
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "https://api.payroll.justworks.com",
      SYNC_WORK_PHONE: "always",
    },
    () => {
      const c = loadConfig();
      assert.deepStrictEqual(
        [
          c.syncName,
          c.syncJobTitle,
          c.syncDepartment,
          c.syncWorkPhone,
          c.syncRecoveryEmail,
          c.syncOrgUnit,
        ],
        ["always", "always", "always", "always", "if-empty", "create"],
      );
    },
  );
  withEnv(
    {
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "x",
      SYNC_ORG_UNIT: "sometimes",
    },
    () => {
      assert.throws(() => loadConfig(), /SYNC_ORG_UNIT/);
    },
  );
});

test("GOOGLE_ADMIN_EMAIL takes a comma-separated list, trimmed and lowercased", () => {
  const config = loadConfig({
    ...baseEnv,
    JW_CLIENT_MODE: "webapp",
    GOOGLE_ADMIN_EMAIL: " Admin@example.com, backup@example.com ,",
  });
  assert.deepEqual(config.googleAdminEmail, [
    "admin@example.com",
    "backup@example.com",
  ]);
});

test("the admin page login defaults to user admin with no password", () => {
  const config = loadConfig({ ...baseEnv, JW_CLIENT_MODE: "webapp" });
  assert.equal(config.adminUsername, "admin");
  assert.equal(config.adminPassword, "");
});
