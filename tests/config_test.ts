/** Config loading tests — especially the JW_CLIENT_MODE discriminated requirements. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig, SECRET_KEYS } from "../src/config.ts";

/** Base env that satisfies everything except JW-mode-specific vars. */
const baseEnv: Record<string, string> = {
  GOOGLE_SERVICE_ACCOUNT_JSON: "{}",
  GOOGLE_ADMIN_EMAIL: "admin@example.com",
  GOOGLE_DOMAIN: "example.com",
  GOOGLE_CUSTOMER_ID: "C01xyz",
  EMAIL_DOMAIN: "example.com",
  WEBHOOK_SECRET: "whsec",
  JW_WEB_USERNAME: "sync@example.com",
  JW_WEB_PASSWORD: "pw",
};

test("partner mode (default) requires OAuth credentials", () => {
  const env = {
    ...baseEnv,
    JW_CLIENT_ID: "cid",
    JW_CLIENT_SECRET: "csecret",
    JW_REDIRECT_URI: "https://example.com/cb",
  };
  const config = loadConfig(env);
  assert.deepStrictEqual(config.jwClientMode, "partner");
  assert.deepStrictEqual(config.jwClientId, "cid");
});

test("partner mode fails when JW_CLIENT_ID missing", () => {
  const env = { ...baseEnv, JW_CLIENT_MODE: "partner" };
  assert.throws(() => loadConfig(env), { message: /JW_CLIENT_ID/ });
});

test("webapp mode needs a username and password beyond the Google settings", () => {
  const config = loadConfig({ ...baseEnv, JW_CLIENT_MODE: "webapp" });
  assert.equal(config.jwClientMode, "webapp");
  assert.equal(config.jwWebCompanyId, "");
  assert.equal(config.jwWebTotpSecret, "");
  // Signing in is the only way to get a session.
  for (const key of ["JW_WEB_USERNAME", "JW_WEB_PASSWORD"]) {
    assert.throws(
      () => loadConfig({ ...baseEnv, JW_CLIENT_MODE: "webapp", [key]: "" }),
      { message: new RegExp(key) },
    );
  }
});

test("webapp mode accepts a company ID", () => {
  const env = {
    ...baseEnv,
    JW_CLIENT_MODE: "webapp",
    JW_WEB_BASE_URL: "https://api.payroll.justworks.com",
    JW_WEB_COMPANY_ID: "company_01xyz",
  };
  const config = loadConfig(env);
  assert.deepStrictEqual(config.jwWebCompanyId, "company_01xyz");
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
  const env = {
    ...baseEnv,
    JW_CLIENT_ID: "id",
    JW_CLIENT_SECRET: "s",
    JW_REDIRECT_URI: "r",
    GOOGLE_DOMAIN: "",
  };
  assert.throws(
    () => loadConfig(env),
    (e) =>
      e instanceof Error && /\n {2}GOOGLE_DOMAIN: Required$/m.test(e.message),
  );
});

test("defaults, coercion and boolean transforms", () => {
  const env = {
    ...baseEnv,
    JW_CLIENT_ID: "id",
    JW_CLIENT_SECRET: "s",
    JW_REDIRECT_URI: "r",
    SYNC_INTERVAL_MINUTES: "15",
    SYNC_INCLUDE_NO_DEPARTMENT: "false",
  };
  const cfg = loadConfig(env);
  assert.equal(cfg.jwClientMode, "partner");
  assert.equal(cfg.syncIntervalMinutes, 15);
  assert.equal(cfg.dryRun, true); // writes need an explicit DRY_RUN=false
  assert.equal(cfg.syncIncludeNoDepartment, false);
  assert.equal(cfg.port, 8080);
  assert.equal(cfg.maxDeletesPerSync, 10);
  assert.equal(cfg.groupPrefix, "justworks");
  assert.equal(cfg.jwBaseUrl, "https://public-api.justworks.com/v1");
});

test("invalid number is reported with its env name", () => {
  const env = {
    ...baseEnv,
    JW_CLIENT_ID: "id",
    JW_CLIENT_SECRET: "s",
    JW_REDIRECT_URI: "r",
    PORT: "abc",
  };
  assert.throws(
    () => loadConfig(env),
    (e) => e instanceof Error && /\n {2}PORT: /.test(e.message),
  );
});

test("WEBHOOK_SECRET is required in partner mode only", () => {
  const partner = {
    JW_CLIENT_ID: "id",
    JW_CLIENT_SECRET: "s",
    JW_REDIRECT_URI: "r",
    WEBHOOK_SECRET: "",
  };
  {
    const env = { ...baseEnv, ...partner };
    assert.throws(() => loadConfig(env), { message: /WEBHOOK_SECRET/ });
  }
  {
    const env = {
      ...baseEnv,
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "https://api.payroll.justworks.com",
      WEBHOOK_SECRET: "",
    };
    assert.equal(loadConfig(env).webhookSecret, "");
  }
});

test("SYNC_DEPARTMENTS is parsed once into a lowercase set", () => {
  const partner = {
    JW_CLIENT_ID: "id",
    JW_CLIENT_SECRET: "s",
    JW_REDIRECT_URI: "r",
  };
  {
    const env = {
      ...baseEnv,
      ...partner,
      SYNC_DEPARTMENTS: " Engineering, Sales ",
    };
    assert.deepStrictEqual(
      loadConfig(env).syncDepartments,
      new Set(["engineering", "sales"]),
    );
  }
  {
    const env = { ...baseEnv, ...partner };
    assert.equal(loadConfig(env).syncDepartments, "*");
  }
});

test("field settings default to Justworks owning names, titles and departments only", () => {
  {
    const env = {
      ...baseEnv,
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "https://api.payroll.justworks.com",
      SYNC_WORK_PHONE: "always",
    };
    const c = loadConfig(env);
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
  }
  {
    const env = {
      ...baseEnv,
      JW_CLIENT_MODE: "webapp",
      JW_WEB_BASE_URL: "x",
      SYNC_ORG_UNIT: "sometimes",
    };
    assert.throws(() => loadConfig(env), /SYNC_ORG_UNIT/);
  }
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

test("secrets are marked on their settings, so the admin page hides them", () => {
  assert.deepEqual([...SECRET_KEYS].sort(), [
    "adminPassword",
    "googleServiceAccountJson",
    "jwClientSecret",
    "jwWebPassword",
    "jwWebTotpSecret",
    "webhookSecret",
  ]);
});

test("groups: the everyone and contractors groups are off unless set", () => {
  const config = loadConfig({ ...baseEnv, JW_CLIENT_MODE: "webapp" });
  assert.equal(config.allStaffGroup, "");
  assert.equal(config.contractorsGroup, "");
});

test("groups: a name without @ is on GOOGLE_DOMAIN", () => {
  const config = loadConfig({
    ...baseEnv,
    JW_CLIENT_MODE: "webapp",
    ALL_STAFF_GROUP: "Everyone",
    CONTRACTORS_GROUP: "team@other.com",
  });
  assert.equal(config.allStaffGroup, "everyone@example.com");
  assert.equal(config.contractorsGroup, "team@other.com");
});

test("ADMIN_EMAILS: errors and changes by default; a list picks; none turns both off", () => {
  const load = (v?: string) => [
    ...loadConfig({
      ...baseEnv,
      JW_CLIENT_MODE: "webapp",
      ...(v && { ADMIN_EMAILS: v }),
    }).adminEmails,
  ];
  assert.deepEqual(load(), ["errors", "changes"]);
  assert.deepEqual(load("Errors"), ["errors"]);
  assert.deepEqual(load("none"), []);
  assert.throws(() => load("errors,weekly"), /ADMIN_EMAILS/);
});

test("EMAIL_DOMAIN defaults to GOOGLE_DOMAIN", () => {
  const { EMAIL_DOMAIN: _, ...env } = baseEnv;
  assert.equal(
    loadConfig({ ...env, JW_CLIENT_MODE: "webapp" }).emailDomain,
    "example.com",
  );
});

test("a Justworks field can't be both public and private", () => {
  const env = { ...baseEnv, JW_CLIENT_MODE: "webapp" };
  const config = loadConfig({
    ...env,
    JUSTWORKS_PUBLIC_FIELDS: "GitHub Username",
    JUSTWORKS_PRIVATE_FIELDS: "pronouns, t-shirt size",
  });
  assert.deepEqual(config.justworksPublicFields, ["GitHub Username"]);
  assert.deepEqual(config.justworksPrivateFields, ["pronouns", "t-shirt size"]);
  assert.throws(
    () =>
      loadConfig({
        ...env,
        JUSTWORKS_PUBLIC_FIELDS: "github username",
        JUSTWORKS_PRIVATE_FIELDS: "GitHub Username",
      }),
    { message: /JUSTWORKS_PRIVATE_FIELDS.*github username/i },
  );
});

test("PROTECTED_GROUP: a bare name is on GOOGLE_DOMAIN, like the other groups", () => {
  const env = { ...baseEnv, JW_CLIENT_MODE: "webapp" };
  assert.equal(
    loadConfig({ ...env, PROTECTED_GROUP: " Admins " }).protectedGroup,
    "admins@example.com",
  );
  assert.equal(
    loadConfig({ ...env, PROTECTED_GROUP: "Keep@Example.com" }).protectedGroup,
    "keep@example.com",
  );
  assert.equal(loadConfig(env).protectedGroup, "");
});
