import assert from "node:assert/strict";
import { test } from "node:test";
import {
  adminDetails,
  createSyncNowRoute,
  createWelcomeRoute,
} from "../src/admin_details.ts";
import { loadConfig } from "../src/config.ts";
import type { CanonicalMember } from "../src/types/internal.ts";

const env = {
  JW_CLIENT_MODE: "webapp",
  JW_WEB_USERNAME: "sync@example.com",
  JW_WEB_PASSWORD: "hunter2",
  GOOGLE_SERVICE_ACCOUNT_JSON: '{"private_key":"KEY"}',
  GOOGLE_ADMIN_EMAIL: "admin@example.com",
  GOOGLE_DOMAIN: "example.com",
  GOOGLE_CUSTOMER_ID: "C123",
  EMAIL_DOMAIN: "example.com",
};
const config = loadConfig(env);

test("details: settings show every variable, secrets only as set or not", () => {
  const html = adminDetails(config, undefined, []);
  assert.match(html, /GOOGLE_DOMAIN/);
  assert.match(html, /example\.com/);
  assert.match(html, /JW_WEB_PASSWORD<\/td>\s*<td>set</);
  assert.match(html, /JW_WEB_TOTP_SECRET<\/td>\s*<td>not set</);
  assert.doesNotMatch(html, /hunter2|KEY/);
});

test("details: a department list is shown as the names", () => {
  const html = adminDetails(
    loadConfig({ ...env, SYNC_DEPARTMENTS: "Eng, Ops" }),
    undefined,
    [],
  );
  assert.match(html, /SYNC_DEPARTMENTS<\/td>\s*<td>eng,ops</);
});

test("details: before the first sync it says so", () => {
  assert.match(adminDetails(config, undefined, []), /No sync has run yet/);
});

test("details: the last run's numbers and the log are shown, escaped", () => {
  const html = adminDetails(
    config,
    {
      finishedAt: "2026-12-11T17:02:28.140Z",
      durationMs: 9428,
      result: {
        actions: [],
        errors: [],
        dryRun: true,
        summary: {
          created: 0,
          updated: 19,
          suspended: 0,
          skipped: 0,
          unchanged: 0,
          errored: 0,
        },
        counts: {
          justworksFetched: 19,
          justworksInScope: 18,
          googleUsers: 27,
          googleLinked: 17,
          groupsCreated: 2,
          groupMembersAdded: 19,
          groupMembersRemoved: 0,
        },
      },
    },
    [
      {
        timestamp: "2026-12-11T17:02:28.140Z",
        level: "warn",
        message: "<b>hi</b>",
        data: { x: 1 },
      },
    ],
  );
  for (const n of ["19", "18", "27", "17", "9.4 s"])
    assert.match(html, new RegExp(n));
  assert.match(html, /&lt;b&gt;hi&lt;\/b&gt;/);
  assert.match(html, /&quot;x&quot;:1/);
});

test("details: a Sync now button posts to /sync and shows a spinner while it waits", () => {
  const html = adminDetails(config, undefined, []);
  assert.match(
    html,
    /<form method="POST" action="\/sync" onsubmit="[^"]*busy[^"]*">/,
  );
  assert.match(html, /Syncing…/);
});

test("sync now: runs a full sync and goes back to the page with its result", async () => {
  let runs = 0;
  const route = createSyncNowRoute({
    fullSync: async () => {
      runs++;
      return {
        actions: [],
        errors: [{ error: "boom" }],
        dryRun: true,
        summary: {
          created: 1,
          updated: 2,
          suspended: 0,
          skipped: 0,
          unchanged: 3,
          errored: 1,
        },
      };
    },
  });
  assert.equal(await route(new Request("http://localhost/sync")), null);
  const res = await route(
    new Request("http://localhost/sync", { method: "POST" }),
  );
  assert.equal(runs, 1);
  const location = new URL(
    res?.headers.get("location") ?? "",
    "http://localhost",
  );
  assert.equal(location.pathname, "/");
  assert.equal(
    location.searchParams.get("error"),
    "Sync finished with 1 error: boom",
  );
});

const ann = {
  givenName: "Ann",
  familyName: "Lee",
  primaryEmail: "ann.lee@example.com",
  recoveryEmail: "ann@home.example",
} as CanonicalMember;

test("details: people with a recovery email get a Send email button", () => {
  const on = loadConfig({ ...env, WELCOME_EMAIL_FROM: "hr@example.com" });
  const html = adminDetails(on, undefined, [], [ann]);
  assert.match(html, /Ann Lee/);
  assert.match(html, /ann@home\.example/);
  assert.match(
    html,
    /<form method="POST" action="\/welcome-email"[^>]*>[\s\S]*name="email" value="ann\.lee@example\.com"[\s\S]*Send email/,
  );
  // Also without WELCOME_EMAIL_FROM: the admin sends it.
  assert.match(adminDetails(config, undefined, [], [ann]), /welcome-email/);
  const off = loadConfig({ ...env, WELCOME_EMAIL_ENABLED: "false" });
  assert.doesNotMatch(adminDetails(off, undefined, [], [ann]), /welcome-email/);
});

test("send welcome: sends to the listed person and goes back to the page", async () => {
  const sent: string[] = [];
  const route = createWelcomeRoute({
    sendWelcome: async (email: string) => {
      sent.push(email);
    },
  });
  const post = (email: string) =>
    route(
      new Request("http://localhost/welcome-email", {
        method: "POST",
        body: new URLSearchParams({ email }),
      }),
    );
  const ok = await post("ann.lee@example.com");
  assert.equal(ok?.status, 302);
  assert.match(ok?.headers.get("location") ?? "", /success=Sent/);
  assert.deepEqual(sent, ["ann.lee@example.com"]);

  const failing = createWelcomeRoute({
    sendWelcome: async () => {
      throw new Error("DRY_RUN is on: refused to send email");
    },
  });
  const bad = await failing(
    new Request("http://localhost/welcome-email", {
      method: "POST",
      body: new URLSearchParams({ email: "ann.lee@example.com" }),
    }),
  );
  assert.match(
    decodeURIComponent(bad?.headers.get("location") ?? ""),
    /error=.*DRY_RUN/,
  );
});

test("details: History lists past syncs, newest first, each with its changes", () => {
  const html = adminDetails(
    config,
    undefined,
    [],
    [],
    [
      {
        finishedAt: "2026-12-11T11:00:00.000Z",
        durationMs: 2000,
        dryRun: true,
        summary: {
          created: 0,
          updated: 1,
          suspended: 0,
          skipped: 0,
          unchanged: 0,
          errored: 1,
        },
        changes: [
          {
            type: "UPDATE",
            email: "ann@example.com",
            fields: ["jobTitle", "manager"],
          },
        ],
        errors: ["Justworks 401 on /x — sign in again"],
      },
    ],
  );
  assert.match(html, /<summary>History<\/summary>/);
  assert.match(html, /2026-12-11 11:00:00 UTC/);
  assert.match(html, /dry run/);
  assert.match(html, /UPDATE ann@example\.com: jobTitle, manager/);
  assert.match(html, /Justworks 401 on \/x/);
  assert.match(adminDetails(config, undefined, []), /No syncs recorded yet/);
});
