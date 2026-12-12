/** SyncOrchestrator against in-memory Justworks and Google fakes. */

import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { GoogleWorkspaceClient } from "../src/clients/google.ts";
import { HttpError, retryPolicy } from "../src/clients/http.ts";
import type { JustworksReadClient } from "../src/clients/types.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { EmailGenerator } from "../src/email.ts";
import { GroupManager } from "../src/groups.ts";
import { SyncHistory } from "../src/history.ts";
import type { Logger } from "../src/logger.ts";
import { SentNotices } from "../src/notices.ts";
import { SyncOrchestrator } from "../src/sync.ts";
import type { GoogleUser } from "../src/types/google.ts";
import type { JustworksMember } from "../src/types/justworks.ts";

retryPolicy.baseDelayMs = 0;
const silent = { info() {}, warn() {}, error() {} };
const ENG_GROUP = "justworks-engineering@example.com";

const baseConfig = loadConfig({
  JW_CLIENT_MODE: "webapp",
  JW_WEB_USERNAME: "sync@example.com",
  JW_WEB_PASSWORD: "pw",
  GOOGLE_SERVICE_ACCOUNT_JSON: "{}",
  GOOGLE_ADMIN_EMAIL: "admin@example.com",
  GOOGLE_DOMAIN: "example.com",
  GOOGLE_CUSTOMER_ID: "C123",
  EMAIL_DOMAIN: "example.com",
  DRY_RUN: "false",
  // Errors only, so tests counting emails see only the one they're about.
  ADMIN_EMAILS: "errors",
});

function jwMember(
  id: string,
  over: Partial<JustworksMember> = {},
): JustworksMember {
  return {
    id,
    given_name: "Ann",
    family_name: id,
    emails: [],
    phones: [],
    department: { id: "d1", name: "Engineering" },
    employment_status: "ACTIVE",
    ...over,
  } as JustworksMember;
}

/** A Google user in sync with jwMember(jwId) unless overridden. */
function googleUser(
  email: string,
  jwId?: string,
  over: Partial<GoogleUser> = {},
): GoogleUser {
  return {
    primaryEmail: email,
    name: { givenName: "Ann", familyName: jwId ?? "x" },
    suspended: false,
    orgUnitPath: "/",
    organizations: [
      { department: "Engineering", description: "FTE", primary: true },
    ],
    externalIds: jwId
      ? [{ type: "custom", customType: "justworks_id", value: jwId }]
      : undefined,
    ...over,
  };
}

interface Call {
  method: string;
  args: unknown[];
}

/** Fake Google: `groups` maps managed group email -> member emails. */
function setup(opts: {
  members: JustworksMember[];
  users: GoogleUser[];
  /** Member emails, or a raw member (one without an email, like "everyone in the organization"). */
  groups?: Record<string, (string | Record<string, string>)[]>;
  config?: Partial<Config>;
  listUsers?: () => Promise<GoogleUser[]>;
  onGetMember?: () => void;
  fail?: (method: string, args: unknown[]) => boolean;
  logger?: Logger;
  history?: SyncHistory;
  /** Whether Google already has the Justworks custom schema (default yes). */
  schema?: boolean;
  /** The Justworks field set's fields and who can read each (default: a private startDate). */
  schemaFields?: Record<string, string>;
  notices?: SentNotices;
  /** Lookups of a newly created group that 404 before Google has it. */
  groupReadyAfter?: number;
  /** Groups made by hand: listed without the "Managed by" tag. */
  unmanaged?: string[];
}) {
  const config = { ...baseConfig, ...opts.config } as Config;
  const groups = opts.groups ?? {};
  const calls: Call[] = [];
  const record =
    (method: string) =>
    async (...args: unknown[]) => {
      if (opts.fail?.(method, args)) throw new Error(`${method} failed`);
      calls.push({ method, args });
    };
  let schema: Record<string, string> | null =
    opts.schemaFields ??
    (opts.schema === false ? null : { startDate: "ADMINS_AND_SELF" });
  const notReady: Record<string, number> = {};
  let schemaChecks = 0;
  const gws = {
    listUsers: opts.listUsers ?? (async () => opts.users),
    getUser: async (email: string) =>
      opts.users.find((u) => u.primaryEmail === email) ?? null,
    createUser: record("createUser"),
    updateUser: record("updateUser"),
    suspendUser: record("suspendUser"),
    listGroups: async () =>
      Object.keys(groups).map((email) => ({
        email,
        name: email,
        description: opts.unmanaged?.includes(email)
          ? "Made by hand"
          : "Managed by jw-gws-sync.",
      })),
    listGroupMembers: async (group: string) => {
      // A new group is found only after `groupReadyAfter` failed lookups.
      if (group in notReady && notReady[group]-- > 0) {
        throw new HttpError("Google API", 404, "Not Found", "");
      }
      if (group in notReady) groups[group] ??= [];
      if (!(group in groups)) {
        throw new HttpError("Google API", 404, "Not Found", "");
      }
      return groups[group].map((m) =>
        typeof m === "string" ? { email: m, role: "MEMBER" } : m,
      );
    },
    createGroup: async (g: { email: string }) => {
      await record("createGroup")(g);
      notReady[g.email] = opts.groupReadyAfter ?? 0;
    },
    addGroupMember: async (group: string, email: string) => {
      if ((notReady[group] ?? 0) > 0) {
        throw new HttpError(
          "Google API",
          404,
          "Resource Not Found: groupKey",
          "",
        );
      }
      await record("addGroupMember")(group, email);
    },
    removeGroupMember: record("removeGroupMember"),
    sendMail: record("sendMail"),
    userSchemaFields: async () => {
      schemaChecks++;
      return (
        schema &&
        Object.entries(schema).map(([fieldName, readAccessType]) => ({
          fieldName,
          readAccessType,
        }))
      );
    },
    saveUserSchemaFields: async (
      fields: { fieldName: string; readAccessType: string }[],
    ) => {
      await record("saveUserSchemaFields")(fields);
      schema = {
        ...schema,
        ...Object.fromEntries(
          fields.map((f) => [f.fieldName, f.readAccessType]),
        ),
      };
    },
    copyPhoto: record("copyPhoto"),
  } as unknown as GoogleWorkspaceClient;
  const jw = {
    listCurrentMembers: async () => opts.members,
    getMember: async (id: string) => {
      opts.onGetMember?.();
      const m = opts.members.find((x) => x.id === id);
      if (!m) throw new Error(`no member ${id}`);
      return m;
    },
  } as JustworksReadClient;
  const sync = new SyncOrchestrator(
    jw,
    gws,
    new EmailGenerator("example.com", gws, silent),
    new GroupManager(gws, config, silent),
    config,
    opts.logger ?? silent,
    opts.history,
    opts.notices,
  );
  const methods = () => calls.map((c) => c.method);
  return { sync, calls, methods, schemaChecks: () => schemaChecks };
}

test("A1: a webhook leaves the rest of the department group alone", async () => {
  const { sync, methods } = setup({
    members: [jwMember("a"), jwMember("b")],
    users: [
      googleUser("ann.a@example.com", "a"),
      googleUser("ann.b@example.com", "b"),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com", "ann.b@example.com"] },
  });
  await sync.syncMember("a");
  assert.deepEqual(methods(), []);
});

test("A2: a terminated member's linked account is suspended", async () => {
  const { sync, calls } = setup({
    members: [jwMember("t", { employment_status: "TERMINATED" })],
    users: [googleUser("ann.t@example.com", "t")],
  });
  const action = await sync.syncMember("t");
  assert.equal(action.type, "SUSPEND");
  assert.deepEqual(calls, [
    { method: "suspendUser", args: ["ann.t@example.com"] },
  ]);
});

test("A2: a full sync suspends a member still listed but terminated (past their last day)", async () => {
  const { sync, calls } = setup({
    members: [jwMember("t", { employment_status: "TERMINATED" })],
    users: [googleUser("ann.t@example.com", "t")],
  });
  await sync.fullSync();
  assert.ok(
    calls.some(
      (c) => c.method === "suspendUser" && c.args[0] === "ann.t@example.com",
    ),
  );
});

test("A2: a terminated member without an account gets none", async () => {
  const { sync, methods } = setup({
    members: [jwMember("t", { employment_status: "TERMINATED" })],
    users: [],
  });
  assert.equal((await sync.syncMember("t")).type, "NO_CHANGE");
  assert.deepEqual(methods(), []);
});

test("A2: a protected terminated member is skipped, not suspended", async () => {
  const { sync, methods } = setup({
    members: [jwMember("t", { employment_status: "TERMINATED" })],
    users: [googleUser("ann.t@example.com", "t")],
    groups: { "admins@example.com": ["ann.t@example.com"] },
    config: { protectedGroup: "admins@example.com" },
  });
  assert.equal((await sync.syncMember("t")).type, "SKIP_PROTECTED");
  assert.deepEqual(methods(), []);
});

test("on leave: kept in a full sync, and a suspended account stays as it is", async () => {
  const { sync, methods } = setup({
    members: [jwMember("l", { employment_status: "ON_LEAVE" })],
    users: [googleUser("ann.l@example.com", "l", { suspended: true })],
  });
  const result = await sync.fullSync();
  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    methods().filter((m) => m !== "createGroup" && m !== "addGroupMember"),
    [],
  );
});

test("A3: a missing protected group fails the sync before any suspension", async () => {
  const { sync, methods } = setup({
    members: [],
    users: [googleUser("gone@example.com", "g")],
    config: { protectedGroup: "admins@example.com" },
  });
  const result = await sync.fullSync();
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].error, /404/);
  assert.deepEqual(methods(), ["sendMail"]); // the error email, no suspension
});

test("A4: a linked member without a work email keeps their Google address", async () => {
  const { sync, methods } = setup({
    members: [jwMember("a")],
    users: [googleUser("ann.a@example.com", "a")],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  const result = await sync.fullSync();
  assert.deepEqual(result.errors, []);
  assert.deepEqual(methods(), []);
  assert.equal(result.summary.unchanged, 1);
});

test("A5: a job title cleared in Justworks is cleared in Google", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a")],
    users: [
      googleUser("ann.a@example.com", "a", {
        organizations: [
          {
            title: "Engineer",
            department: "Engineering",
            description: "FTE",
            primary: true,
          },
        ],
      }),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await sync.fullSync();
  assert.deepEqual(calls, [
    {
      method: "updateUser",
      args: [
        "ann.a@example.com",
        {
          organizations: [
            {
              title: undefined,
              department: "Engineering",
              description: "FTE",
              primary: true,
            },
          ],
        },
      ],
    },
  ]);
});

test("A6: a webhook sync waits for a running full sync", async () => {
  const events: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const users = [googleUser("ann.a@example.com", "a")];
  let first = true;
  const { sync } = setup({
    members: [jwMember("a")],
    users,
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
    listUsers: async () => {
      if (first) {
        first = false;
        await gate;
        events.push("full sync listed users");
      }
      return users;
    },
    onGetMember: () => events.push("webhook fetched member"),
  });
  const full = sync.fullSync();
  const webhook = sync.syncMember("a");
  await new Promise((r) => setTimeout(r, 10));
  release();
  await Promise.all([full, webhook]);
  assert.deepEqual(events, [
    "full sync listed users",
    "webhook fetched member",
  ]);
});

test("circuit breaker: too many suspensions changes nothing", async () => {
  const { sync, methods } = setup({
    members: [jwMember("new")],
    users: [googleUser("x@example.com", "x"), googleUser("y@example.com", "y")],
    config: { maxDeletesPerSync: 1 },
  });
  const result = await sync.fullSync();
  assert.match(result.errors[0].error, /Circuit breaker/);
  // Only the error email: no change reached Google.
  assert.deepEqual(methods(), ["sendMail"]);
  // Nothing was applied, so nothing is reported as done.
  assert.equal(result.summary.suspended, 0);
  assert.equal(result.summary.created, 0);
});

test("suspends a linked user missing from Justworks; skips protected and unlinked users", async () => {
  const { sync, calls, methods } = setup({
    members: [],
    users: [
      googleUser("gone@example.com", "g"),
      googleUser("admin@example.com", "p"),
      googleUser("manual@example.com"),
    ],
    groups: { "admins@example.com": ["admin@example.com"] },
    config: { protectedGroup: "admins@example.com" },
  });
  const result = await sync.fullSync();
  assert.deepEqual(methods(), ["suspendUser"]);
  assert.deepEqual(calls[0].args, ["gone@example.com"]);
  assert.equal(result.summary.skipped, 1);
});

test("dry run: no changes from a full sync or a webhook", async () => {
  const { sync, methods } = setup({
    members: [
      jwMember("new"),
      jwMember("t", { employment_status: "TERMINATED" }),
    ],
    users: [
      googleUser("gone@example.com", "g"),
      googleUser("ann.t@example.com", "t"),
      googleUser("old@example.com", "x", { suspended: true }),
    ],
    // Two suspensions planned: above the default limit of 1.
    config: { dryRun: true, maxDeletesPerSync: 10 },
  });
  const result = await sync.fullSync();
  assert.ok(result.summary.created > 0 && result.summary.suspended > 0);
  await sync.syncMember("t");
  await sync.syncMember("new");
  assert.deepEqual(methods(), []);
});

test("create: stamps the justworks_id and forces a password change", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("n", {
        given_name: "Nia",
        family_name: "Ng",
        job_title: "SRE",
        phones: [{ type: "WORK", number: "555" }],
      }),
    ],
    users: [],
  });
  await sync.fullSync();
  const create = calls.find((c) => c.method === "createUser");
  const payload = create?.args[0] as Record<string, unknown>;
  assert.equal(payload.primaryEmail, "nia.ng@example.com");
  assert.equal(payload.changePasswordAtNextLogin, true);
  assert.equal(String(payload.password).length, 24);
  assert.deepEqual(payload.externalIds, [
    { type: "custom", customType: "justworks_id", value: "n" },
  ]);
  assert.deepEqual(payload.phones, [{ value: "555", type: "work" }]);
  assert.deepEqual(payload.organizations, [
    {
      title: "SRE",
      department: "Engineering",
      description: "FTE",
      primary: true,
    },
  ]);
});

test("update: entries the sync doesn't own survive an update", async () => {
  const { sync, calls } = setup({
    config: { syncWorkPhone: "always" },
    members: [
      jwMember("a", {
        job_title: "SRE",
        phones: [{ type: "WORK", number: "555-0002" }],
      } as Partial<JustworksMember>),
    ],
    users: [
      googleUser("ann.a@example.com", "a", {
        phones: [
          { value: "555-0001", type: "work" },
          { value: "555-9999", type: "mobile" },
        ],
        organizations: [
          { title: "Board member", primary: false },
          { title: "Engineer", department: "Engineering", primary: true },
        ],
      }),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await sync.fullSync();
  assert.deepEqual(calls, [
    {
      method: "updateUser",
      args: [
        "ann.a@example.com",
        {
          organizations: [
            { title: "Board member", primary: false },
            {
              title: "SRE",
              department: "Engineering",
              description: "FTE",
              primary: true,
            },
          ],
          phones: [
            { value: "555-9999", type: "mobile" },
            { value: "555-0002", type: "work" },
          ],
        },
      ],
    },
  ]);
});

test("update: linking by email keeps the user's other external IDs", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("a", {
        emails: [{ type: "WORK", address: "ann.a@example.com" }],
      }),
    ],
    users: [
      googleUser("ann.a@example.com", undefined, {
        name: { givenName: "Ann", familyName: "a" },
        externalIds: [{ type: "organization", value: "EMP-7" }],
      }),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await sync.fullSync();
  assert.deepEqual(calls, [
    {
      method: "updateUser",
      args: [
        "ann.a@example.com",
        {
          externalIds: [
            { type: "organization", value: "EMP-7" },
            { type: "custom", customType: "justworks_id", value: "a" },
          ],
        },
      ],
    },
  ]);
});

test("update: an active member suspended in Google is unsuspended and shown in the directory again", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a")],
    users: [googleUser("ann.a@example.com", "a", { suspended: true })],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await sync.fullSync();
  assert.deepEqual(calls, [
    {
      method: "updateUser",
      args: [
        "ann.a@example.com",
        { suspended: false, includeInGlobalAddressList: true },
      ],
    },
  ]);
});

test("groups: a full sync adds missing and removes extra members", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a"), jwMember("b")],
    users: [
      googleUser("ann.a@example.com", "a"),
      googleUser("ann.b@example.com", "b"),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com", "stray@example.com"] },
  });
  await sync.fullSync();
  assert.deepEqual(calls, [
    { method: "addGroupMember", args: [ENG_GROUP, "ann.b@example.com"] },
    { method: "removeGroupMember", args: [ENG_GROUP, "stray@example.com"] },
  ]);
});

test("groups: a department without a group gets one", async () => {
  const { sync, methods } = setup({
    members: [jwMember("a")],
    users: [googleUser("ann.a@example.com", "a")],
  });
  await sync.fullSync();
  assert.deepEqual(methods(), ["createGroup", "addGroupMember"]);
});

test("a webhook after a failed create retries the same address, not name2@", async () => {
  let failCreate = true;
  const { sync, calls } = setup({
    members: [jwMember("n")],
    users: [],
    fail: (method) => method === "createUser" && failCreate,
  });
  const result = await sync.fullSync();
  assert.equal(result.errors.length, 1);
  failCreate = false;
  await sync.syncMember("n");
  const created = calls
    .filter((c) => c.method === "createUser")
    .map((c) => (c.args[0] as { primaryEmail: string }).primaryEmail);
  assert.deepEqual(created, ["ann.n@example.com"]);
});

test("duplicate stamped accounts: the active one is used everywhere", async () => {
  const users = [
    googleUser("ann.old@example.com", "a", { suspended: true }),
    googleUser("ann.a@example.com", "a"),
  ];
  const full = setup({ members: [jwMember("a")], users });
  await full.sync.fullSync();
  assert.deepEqual(full.calls, [
    {
      method: "createGroup",
      args: [
        {
          email: ENG_GROUP,
          name: "Justworks Engineering",
          description: "Engineering department group. Managed by jw-gws-sync.",
        },
      ],
    },
    { method: "addGroupMember", args: [ENG_GROUP, "ann.a@example.com"] },
  ]);

  const hook = setup({
    members: [jwMember("a", { employment_status: "TERMINATED" })],
    users,
  });
  await hook.sync.syncMember("a");
  assert.deepEqual(hook.calls, [
    { method: "suspendUser", args: ["ann.a@example.com"] },
  ]);
});

test("groups: one failed add doesn't stop the department's other changes", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a"), jwMember("b")],
    users: [
      googleUser("ann.a@example.com", "a"),
      googleUser("ann.b@example.com", "b"),
    ],
    groups: { [ENG_GROUP]: ["stray@example.com"] },
    fail: (method, args) =>
      method === "addGroupMember" && args[1] === "ann.a@example.com",
  });
  const result = await sync.fullSync();
  assert.deepEqual(calls, [
    { method: "addGroupMember", args: [ENG_GROUP, "ann.b@example.com"] },
    { method: "removeGroupMember", args: [ENG_GROUP, "stray@example.com"] },
    { method: "sendMail", args: calls[2]?.args },
  ]);
  // Still reported, so the admin page doesn't call the sync clean.
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].error, /ann\.a@example\.com/);
});

test("a change that fails is counted as an error, not as done", async () => {
  const { sync } = setup({
    members: [jwMember("a"), jwMember("n")],
    users: [googleUser("ann.a@example.com", "a")],
    fail: (method) => method === "createUser",
  });
  const result = await sync.fullSync();
  assert.equal(result.summary.created, 0);
  assert.equal(result.summary.errored, 1);
  assert.equal(result.errors.length, 1);
});

test("recovery email: a new user gets the Justworks personal email", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("a", {
        emails: [{ type: "PERSONAL", address: "ann@home.example" }],
      }),
    ],
    users: [],
  });
  await sync.fullSync();
  const recovery = calls
    .filter((c) => c.method === "createUser")
    .map((c) => (c.args[0] as { recoveryEmail?: string }).recoveryEmail);
  assert.deepEqual(recovery, ["ann@home.example"]);
});

test("recovery email: by default one the person set is kept", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("a", {
        emails: [{ type: "PERSONAL", address: "ann@new.example" }],
      }),
    ],
    users: [
      googleUser("ann.a@example.com", "a", {
        recoveryEmail: "ann@own.example",
      }),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await sync.fullSync();
  assert.deepEqual(calls, []);
});

test("recovery email: with SYNC_RECOVERY_EMAIL=always a changed one is updated, a removed one cleared", async () => {
  const always = { syncRecoveryEmail: "always" } as const;
  const changed = setup({
    config: always,
    members: [
      jwMember("a", {
        emails: [{ type: "PERSONAL", address: "ann@new.example" }],
      }),
    ],
    users: [
      googleUser("ann.a@example.com", "a", {
        recoveryEmail: "ann@old.example",
      }),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await changed.sync.fullSync();
  assert.deepEqual(changed.calls, [
    {
      method: "updateUser",
      args: ["ann.a@example.com", { recoveryEmail: "ann@new.example" }],
    },
  ]);

  const removed = setup({
    config: always,
    members: [jwMember("a")],
    users: [
      googleUser("ann.a@example.com", "a", {
        recoveryEmail: "ann@old.example",
      }),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await removed.sync.fullSync();
  assert.deepEqual(removed.calls, [
    {
      method: "updateUser",
      args: ["ann.a@example.com", { recoveryEmail: "" }],
    },
  ]);
});

test("recovery email: a case-only difference is not a change", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("a", {
        emails: [{ type: "PERSONAL", address: "Ann@Home.example" }],
      }),
    ],
    users: [
      googleUser("ann.a@example.com", "a", {
        recoveryEmail: "ann@home.example",
      }),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await sync.fullSync();
  assert.deepEqual(calls, []);
});

test("recovery email: an address on the company domain is not used", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("a", {
        emails: [{ type: "PERSONAL", address: "ann.a@example.com" }],
      }),
    ],
    users: [googleUser("ann.a@example.com", "a")],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await sync.fullSync();
  assert.deepEqual(calls, []);
});

test("field settings: a department change keeps the title Google has when titles aren't synced", async () => {
  const { sync, calls } = setup({
    config: { syncJobTitle: "create" },
    members: [
      jwMember("a", {
        job_title: "Engineer",
        department: { id: "d2", name: "Ops" },
      }),
    ],
    users: [
      googleUser("ann.a@example.com", "a", {
        organizations: [
          { title: "Lead", department: "Engineering", primary: true },
        ],
      }),
    ],
  });
  await sync.fullSync();
  const update = calls.find((c) => c.method === "updateUser");
  assert.deepEqual(update?.args[1], {
    organizations: [
      { title: "Lead", department: "Ops", description: "FTE", primary: true },
    ],
  });
});

test("field settings: by default the org unit of an existing account is left alone", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a")],
    users: [
      googleUser("ann.a@example.com", "a", { orgUnitPath: "/Contractors" }),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await sync.fullSync();
  assert.deepEqual(calls, []);
});

test("dry run: logs each change without the person's Google profile", async () => {
  const lines: unknown[] = [];
  const { sync } = setup({
    config: { dryRun: true },
    logger: {
      info: (_m: string, d?: unknown) => lines.push(d),
      warn() {},
      error() {},
    },
    members: [jwMember("a", { job_title: "Engineer" })],
    users: [
      googleUser("ann.a@example.com", "a", {
        recoveryPhone: "+15550100",
      } as Partial<GoogleUser>),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com"] },
  });
  await sync.fullSync();
  assert.ok(
    lines.some(
      (d) =>
        JSON.stringify(d) ===
        JSON.stringify({
          email: "ann.a@example.com",
          changes: { jobTitle: "Engineer" },
        }),
    ),
    JSON.stringify(lines),
  );
  assert.doesNotMatch(JSON.stringify(lines), /recoveryPhone|\+15550100/);
});

test("a full sync records its numbers for the admin page", async () => {
  const { sync } = setup({
    members: [jwMember("a"), jwMember("b")],
    users: [
      googleUser("ann.a@example.com", "a"),
      googleUser("other@example.com"),
    ],
  });
  const before = sync.lastRun;
  assert.equal(before, undefined);
  await sync.fullSync();
  const run = sync.lastRun;
  assert.ok(run);
  assert.ok(Date.parse(run.finishedAt) > 0);
  assert.deepEqual(run.result.counts, {
    justworksFetched: 2,
    justworksInScope: 2,
    googleUsers: 2,
    googleLinked: 1,
    groupsCreated: 1,
    groupMembersAdded: 2,
    groupMembersRemoved: 0,
  });
});

test("an admin account is never suspended, even when its member left", async () => {
  const { sync, calls } = setup({
    members: [jwMember("t", { employment_status: "TERMINATED" })],
    users: [googleUser("ann.t@example.com", "t")],
    // loadConfig lowercases these (see config_test).
    config: { googleAdminEmail: ["admin@example.com", "ann.t@example.com"] },
  });
  const action = await sync.syncMember("t");
  assert.equal(action.type, "SKIP_PROTECTED");
  const result = await sync.fullSync();
  assert.ok(result.actions.every((a) => a.type !== "SUSPEND"));
  assert.ok(!calls.some((c) => c.method === "suspendUser"));
});

test("an admin account is never removed from a department group", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a")],
    users: [googleUser("ann.a@example.com", "a")],
    groups: { [ENG_GROUP]: ["ann.a@example.com", "admin@example.com"] },
    config: { googleAdminEmail: ["admin@example.com"] },
  });
  await sync.fullSync();
  assert.ok(!calls.some((c) => c.method === "removeGroupMember"));
});

const newHire = () =>
  jwMember("a", {
    emails: [{ type: "PERSONAL", address: "ann@home.example" }],
  });

test("welcome email: a new account is announced at the personal email", async () => {
  const { sync, calls, methods } = setup({
    members: [newHire()],
    users: [],
    config: { welcomeEmailFrom: "hr@example.com" },
  });
  await sync.fullSync();
  assert.ok(methods().indexOf("sendMail") > methods().indexOf("createUser"));
  const sent = calls.find((c) => c.method === "sendMail");
  const [from, to, subject, text] = (sent?.args ?? []) as string[];
  assert.equal(from, "hr@example.com");
  assert.equal(to, "ann@home.example");
  assert.match(subject, /Google account/);
  assert.match(text, /ann\.a@example\.com/);
  assert.match(text, /Forgot password/);
  assert.doesNotMatch(text, /password: /i); // never a password in the email
});

test("welcome email: sent from the first GOOGLE_ADMIN_EMAIL unless WELCOME_EMAIL_FROM is set", async () => {
  const byDefault = setup({ members: [newHire()], users: [] });
  await byDefault.sync.fullSync();
  const sent = byDefault.calls.find((c) => c.method === "sendMail");
  assert.equal(sent?.args[0], "admin@example.com");
});

test("welcome email: WELCOME_EMAIL_ENABLED=false sends none, and the page can't resend", async () => {
  const { sync, methods } = setup({
    members: [newHire()],
    users: [
      googleUser("ann.b@example.com", "b", { recoveryEmail: "b@home.example" }),
    ],
    config: { welcomeEmailEnabled: false },
  });
  await sync.fullSync();
  assert.ok(methods().includes("createUser"));
  assert.ok(!methods().includes("sendMail"));
  await assert.rejects(sync.sendWelcome("ann.b@example.com"), /disabled/);
});

test("welcome email: none without a personal email", async () => {
  const noPersonal = setup({ members: [jwMember("a")], users: [] });
  await noPersonal.sync.fullSync();
  assert.ok(!noPersonal.methods().includes("sendMail"));
  assert.ok(noPersonal.methods().includes("createUser"));
});

test("welcome email: a failed send leaves the account created", async () => {
  const { sync } = setup({
    members: [newHire()],
    users: [],
    config: { welcomeEmailFrom: "hr@example.com" },
    fail: (method) => method === "sendMail",
  });
  const result = await sync.fullSync();
  assert.equal(result.summary.created, 1);
});

test("welcome email: resends go to the recovery email Google has, never one only Justworks has", async () => {
  const { sync, calls } = setup({
    members: [
      newHire(),
      jwMember("b"),
      jwMember("c", {
        emails: [{ type: "PERSONAL", address: "c@home.example" }],
      }),
    ],
    users: [
      // Google's recovery email differs from Justworks: Google's wins.
      googleUser("ann.a@example.com", "a", {
        recoveryEmail: "ann@google.example",
      }),
      // In Justworks only, not yet in Google: not listed.
      googleUser("ann.b@example.com", "b"),
      googleUser("ann.c@example.com", "c", {
        suspended: true,
        recoveryEmail: "c@home.example",
      }),
    ],
    config: { welcomeEmailFrom: "hr@example.com" },
  });
  await sync.fullSync();
  assert.deepEqual(
    sync.welcomeList.map((m) => [m.primaryEmail, m.recoveryEmail]),
    [["ann.a@example.com", "ann@google.example"]],
  );
  await sync.sendWelcome("ann.a@example.com");
  const sent = calls.filter((c) => c.method === "sendMail");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].args[1], "ann@google.example");
  // Only people on the list: the page can't send to anyone else.
  await assert.rejects(sync.sendWelcome("ann.b@example.com"), /recovery email/);
});

test("welcome email: a failed resend is reported to the page", async () => {
  const { sync } = setup({
    members: [newHire()],
    users: [
      googleUser("ann.a@example.com", "a", {
        recoveryEmail: "ann@home.example",
      }),
    ],
    config: { welcomeEmailFrom: "hr@example.com" },
    fail: (method) => method === "sendMail",
  });
  await sync.fullSync();
  await assert.rejects(
    sync.sendWelcome("ann.a@example.com"),
    /sendMail failed/,
  );
});

test("a linked account keeps its address when the Justworks work email changes, with a warning", async () => {
  const warnings: string[] = [];
  const logger = {
    info: () => {},
    error: () => {},
    warn: (msg: string) => warnings.push(msg),
  };
  const member = (id: string, address: string) =>
    jwMember(id, { emails: [{ type: "WORK", address }] });
  const { sync, methods } = setup({
    members: [
      member("a", "ana.new@example.com"),
      member("b", "bob.alias@example.com"),
    ],
    users: [
      googleUser("ana@example.com", "a"),
      googleUser("bob@example.com", "b", {
        aliases: ["bob.alias@example.com"],
      }),
    ],
    logger,
  });
  await sync.fullSync();
  assert.ok(!methods().includes("createUser"));
  assert.deepEqual(warnings, [
    "Work email in Justworks differs from the linked Google account; not renamed",
  ]);
});

test("welcome email: the list includes accounts matched by email but not yet stamped (e.g. in a dry run)", async () => {
  const { sync } = setup({
    members: [
      jwMember("a", {
        emails: [{ type: "WORK", address: "ann.a@example.com" }],
      }),
    ],
    // No justworks_id yet: the sync links it by its work email.
    users: [
      googleUser("ann.a@example.com", undefined, {
        recoveryEmail: "ann@home.example",
      }),
      // Not a Justworks employee: never listed.
      googleUser("someone@example.com", undefined, {
        recoveryEmail: "x@home.example",
      }),
    ],
    config: { dryRun: true },
  });
  await sync.fullSync();
  assert.deepEqual(
    sync.welcomeList.map((m) => m.primaryEmail),
    ["ann.a@example.com"],
  );
});

test("error email: a sync's errors go to the sender and admins, even in a dry run, once until they change", async () => {
  let failing = "createUser";
  const { sync, calls } = setup({
    members: [jwMember("a")],
    users: [],
    config: {
      dryRun: true,
      googleAdminEmail: ["admin@example.com", "it@example.com"],
      welcomeEmailFrom: "hr@example.com",
    },
    // Dry run makes no Google writes, so fail the read instead.
    listUsers: async () => {
      throw new Error(`${failing} failed`);
    },
  });
  const sent = () => calls.filter((c) => c.method === "sendMail");

  await sync.fullSync();
  assert.equal(sent().length, 1);
  const [from, to, subject, text] = sent()[0].args as string[];
  assert.equal(from, "hr@example.com");
  assert.equal(to, "hr@example.com, admin@example.com, it@example.com");
  assert.match(subject, /sync failed/i);
  assert.match(text, /createUser failed/);

  await sync.fullSync(); // same error: no second email
  assert.equal(sent().length, 1);
  failing = "listUsers";
  await sync.fullSync(); // a different one: emailed
  assert.equal(sent().length, 2);
});

test("error email: none with ADMIN_EMAILS=none, or when the sync succeeds", async () => {
  const off = setup({
    members: [jwMember("a")],
    users: [],
    config: { adminEmails: new Set() },
    fail: (method) => method === "createUser",
  });
  await off.sync.fullSync();
  assert.ok(!off.methods().includes("sendMail"));

  const ok = setup({ members: [], users: [] });
  await ok.sync.fullSync();
  assert.ok(!ok.methods().includes("sendMail"));
});

test("history: each full sync is recorded, with who changed and which fields", async () => {
  const history = new SyncHistory(
    join(await mkdtemp(join(tmpdir(), "sync-history-")), "history.json"),
  );
  await history.load();
  const { sync } = setup({
    members: [jwMember("a", { job_title: "CTO" }), jwMember("n")],
    users: [googleUser("ann.a@example.com", "a")],
    history,
  });
  await sync.fullSync();
  const [run] = history.recent();
  assert.equal(run.dryRun, false);
  assert.deepEqual(
    run.changes.map((c) => [c.type, c.email, c.fields]),
    [
      ["UPDATE", "ann.a@example.com", ["jobTitle"]],
      ["CREATE", "ann.n@example.com", undefined],
    ],
  );
});

test("manager: set to the manager's Google address; other relations kept", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a", { manager_id: "b" }), jwMember("b")],
    users: [
      googleUser("ann.a@example.com", "a", {
        relations: [{ type: "assistant", value: "pa@example.com" }],
      }),
      googleUser("ann.b@example.com", "b"),
    ],
  });
  await sync.fullSync();
  const update = calls.find(
    (c) => c.method === "updateUser" && c.args[0] === "ann.a@example.com",
  );
  assert.deepEqual(
    (update?.args[1] as { relations?: unknown } | undefined)?.relations,
    [
      { type: "assistant", value: "pa@example.com" },
      { type: "manager", value: "ann.b@example.com" },
    ],
  );
  // A person without a manager, or whose manager is outside the sync, is left alone.
  assert.ok(
    !calls.some(
      (c) => c.method === "updateUser" && c.args[0] === "ann.b@example.com",
    ),
  );
});

test("manager: SYNC_MANAGER=if-empty keeps a manager Google already has", async () => {
  const { sync, methods } = setup({
    members: [jwMember("a", { manager_id: "b" }), jwMember("b")],
    users: [
      googleUser("ann.a@example.com", "a", {
        relations: [{ type: "manager", value: "someone@example.com" }],
      }),
      googleUser("ann.b@example.com", "b"),
    ],
    config: { syncManager: "if-empty" },
  });
  await sync.fullSync();
  assert.ok(!methods().includes("updateUser"));
});

test("all-staff group: adds new people, removes linked leavers, keeps everyone else", async () => {
  const everyone = "everyone@example.com";
  const { sync, calls } = setup({
    members: [jwMember("a"), jwMember("b")],
    users: [
      googleUser("ann.a@example.com", "a"),
      googleUser("ann.b@example.com", "b"),
      googleUser("gone@example.com", "x", { suspended: true }),
      googleUser("svc@example.com"),
    ],
    groups: {
      [ENG_GROUP]: ["ann.a@example.com", "ann.b@example.com"],
      [everyone]: [
        "ann.a@example.com",
        "gone@example.com",
        "svc@example.com",
        "admin@example.com",
        // "All users in the organization": a member with no email.
        { id: "C01abc", role: "MEMBER", type: "CUSTOMER" },
      ],
    },
    config: { allStaffGroup: everyone },
  });
  const result = await sync.fullSync();
  assert.deepEqual(result.errors, []);
  const changes = calls
    .filter((c) => c.args[0] === everyone)
    .map((c) => [c.method, c.args[1]]);
  assert.deepEqual(changes, [
    ["addGroupMember", "ann.b@example.com"],
    ["removeGroupMember", "gone@example.com"],
  ]);
});

test("contractors group: contractors only, created on first use", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a"), jwMember("c", { is_contractor: true })],
    users: [
      googleUser("ann.a@example.com", "a"),
      googleUser("ann.c@example.com", "c"),
    ],
    groups: { [ENG_GROUP]: ["ann.a@example.com", "ann.c@example.com"] },
    config: { contractorsGroup: "contractors@example.com" },
  });
  await sync.fullSync();
  assert.deepEqual(
    calls
      .filter((c) => JSON.stringify(c.args).includes("contractors@"))
      .map((c) => c.method),
    ["createGroup", "addGroupMember"],
  );
  assert.deepEqual(calls.find((c) => c.method === "addGroupMember")?.args, [
    "contractors@example.com",
    "ann.c@example.com",
  ]);
});

test("change email: a sync's changes go to the sender and admins, once until they change", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a", { job_title: "CTO" }), jwMember("n")],
    users: [googleUser("ann.a@example.com", "a")],
    config: { dryRun: true, adminEmails: new Set(["changes"]) },
  });
  const sent = () =>
    calls.filter(
      (c) => c.method === "sendMail" && /change/i.test(String(c.args[2])),
    );

  await sync.fullSync();
  assert.equal(sent().length, 1);
  const [from, to, subject, text] = sent()[0].args as string[];
  assert.equal(from, "admin@example.com");
  assert.equal(to, "admin@example.com");
  assert.match(subject, /2 changes/);
  assert.match(text, /dry run/);
  assert.match(text, /UPDATE ann\.a@example\.com: jobTitle/);
  assert.match(text, /CREATE ann\.n@example\.com/);

  await sync.fullSync(); // the same plan: no second email
  assert.equal(sent().length, 1);
});

test("change email: none unless ADMIN_EMAILS has changes, or when nothing changes", async () => {
  const off = setup({
    members: [jwMember("n")],
    users: [],
    config: { adminEmails: new Set(["errors"]) },
  });
  await off.sync.fullSync();
  assert.ok(!off.methods().includes("sendMail"));

  const same = setup({
    members: [jwMember("a")],
    users: [googleUser("ann.a@example.com", "a")],
    config: { adminEmails: new Set(["changes"]) },
  });
  await same.sync.fullSync();
  assert.ok(!same.methods().includes("sendMail"));
});

test("change email: one change is singular", async () => {
  const { sync, calls } = setup({
    members: [jwMember("n")],
    users: [],
    config: { adminEmails: new Set(["changes"]) },
  });
  await sync.fullSync();
  assert.equal(
    calls.find((c) => c.method === "sendMail")?.args[2],
    "jw-gws-sync: 1 change",
  );
});

test("history and change email list only what was applied", async () => {
  const history = new SyncHistory(
    join(await mkdtemp(join(tmpdir(), "sync-history-")), "history.json"),
  );
  await history.load();
  const { sync } = setup({
    members: [jwMember("a", { job_title: "CTO" }), jwMember("n")],
    users: [googleUser("ann.a@example.com", "a")],
    fail: (method) => method === "createUser",
    history,
  });
  await sync.fullSync();
  const [run] = history.recent();
  assert.deepEqual(
    run.changes.map((c) => c.email),
    ["ann.a@example.com"],
  );
  assert.match(run.errors[0], /CREATE ann\.n@example\.com/);
});

test("history: a tripped circuit breaker lists no changes", async () => {
  const history = new SyncHistory(
    join(await mkdtemp(join(tmpdir(), "sync-history-")), "history.json"),
  );
  await history.load();
  const { sync } = setup({
    members: [],
    users: [googleUser("x@example.com", "x"), googleUser("y@example.com", "y")],
    config: { maxDeletesPerSync: 1 },
    history,
  });
  await sync.fullSync();
  assert.deepEqual(history.recent()[0].changes, []);
});

test("admin emails: a restart doesn't resend what the last sync already emailed", async () => {
  const path = join(
    await mkdtemp(join(tmpdir(), "sync-history-")),
    "history.json",
  );
  const run = async () => {
    const history = new SyncHistory(path);
    await history.load();
    const { sync, methods } = setup({
      members: [jwMember("n")],
      users: [],
      config: { dryRun: true, adminEmails: new Set(["changes"]) },
      history,
    });
    await sync.fullSync();
    return methods().filter((m) => m === "sendMail").length;
  };
  assert.equal(await run(), 1);
  assert.equal(await run(), 0); // same plan after a restart
});

test("all-staff group: protected people and people outside SYNC_DEPARTMENTS stay", async () => {
  const everyone = "everyone@example.com";
  const { sync, calls } = setup({
    members: [
      jwMember("a"),
      jwMember("s", { department: { id: "d2", name: "Sales" } }),
    ],
    users: [
      googleUser("ann.a@example.com", "a"),
      googleUser("ann.s@example.com", "s"),
      googleUser("boss@example.com", "b"),
    ],
    groups: {
      [ENG_GROUP]: ["ann.a@example.com"],
      [everyone]: [
        "ann.a@example.com",
        "ann.s@example.com",
        "boss@example.com",
      ],
      "admins@example.com": ["boss@example.com"],
    },
    config: {
      allStaffGroup: everyone,
      protectedGroup: "admins@example.com",
      syncDepartments: new Set(["engineering"]),
      syncIncludeNoDepartment: false,
    },
  });
  await sync.fullSync();
  assert.ok(!calls.some((c) => c.method === "removeGroupMember"));
});

test("contractors group: left alone in partner mode, which has no contractors", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a")],
    users: [googleUser("ann.a@example.com", "a")],
    groups: {
      [ENG_GROUP]: ["ann.a@example.com"],
      "contractors@example.com": ["ann.a@example.com"],
    },
    config: {
      jwClientMode: "partner",
      contractorsGroup: "contractors@example.com",
    },
  });
  await sync.fullSync();
  assert.ok(
    !calls.some((c) => JSON.stringify(c.args).includes("contractors@")),
  );
});

test("contractors group: limited access (international) employees go in too", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a"), jwMember("i", { limited_access: true })],
    users: [
      googleUser("ann.a@example.com", "a"),
      googleUser("ann.i@example.com", "i"),
    ],
    groups: {
      [ENG_GROUP]: ["ann.a@example.com", "ann.i@example.com"],
      "contractors@example.com": [],
    },
    config: { contractorsGroup: "contractors@example.com" },
  });
  await sync.fullSync();
  assert.deepEqual(
    calls
      .filter((c) => c.args[0] === "contractors@example.com")
      .map((c) => [c.method, c.args[1]]),
    [["addGroupMember", "ann.i@example.com"]],
  );
});

const PROFILE = {
  office: "Lisbon",
  home_city: "Austin",
  home_region: "TX",
  employee_id: "E7",
  start_date: "2026-01-05",
};

test("profile: office, work address, employee ID and start date go to Google; other entries stay", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a", PROFILE)],
    users: [
      googleUser("ann.a@example.com", "a", {
        locations: [
          { type: "custom", area: "Home" },
          { type: "desk", area: "Portugal" }, // the country, as before
        ],
        addresses: [{ type: "home", formatted: "1 Main St" }],
        externalIds: [
          { type: "custom", customType: "justworks_id", value: "a" },
          { type: "custom", customType: "badge", value: "B1" },
        ],
      }),
    ],
  });
  await sync.fullSync();
  const update = calls.find((c) => c.method === "updateUser")
    ?.args[1] as Record<string, unknown>;
  // The office is the Building ID, which the Admin console shows.
  assert.deepEqual(update.locations, [
    { type: "custom", area: "Home" },
    { type: "desk", area: "Lisbon", buildingId: "Lisbon" },
  ]);
  assert.deepEqual(update.addresses, [
    { type: "home", formatted: "1 Main St" },
    { type: "work", locality: "Austin", region: "TX", formatted: "Austin, TX" },
  ]);
  assert.deepEqual(update.externalIds, [
    { type: "custom", customType: "badge", value: "B1" },
    { type: "custom", customType: "justworks_id", value: "a" },
    { type: "organization", value: "E7" },
  ]);
  assert.deepEqual(update.customSchemas, {
    Justworks: { startDate: "2026-01-05" },
  });
});

test("profile: nothing to update when Google already matches; unknown values leave Google as it is", async () => {
  const { sync, methods } = setup({
    members: [jwMember("a", PROFILE), jwMember("b")],
    users: [
      googleUser("ann.a@example.com", "a", {
        locations: [{ type: "desk", area: "Lisbon", buildingId: "Lisbon" }],
        addresses: [{ type: "work", formatted: "Austin, TX" }],
        externalIds: [
          { type: "custom", customType: "justworks_id", value: "a" },
          { type: "organization", value: "E7" },
        ],
        customSchemas: { Justworks: { startDate: "2026-01-05" } },
      }),
      googleUser("ann.b@example.com", "b", {
        locations: [{ type: "desk", area: "Paris" }],
      }),
    ],
  });
  await sync.fullSync();
  assert.ok(!methods().includes("updateUser"));
});

test("profile: a new account gets them too", async () => {
  const { sync, calls } = setup({
    members: [jwMember("n", PROFILE)],
    users: [],
  });
  await sync.fullSync();
  const created = calls.find((c) => c.method === "createUser")
    ?.args[0] as Record<string, unknown>;
  assert.deepEqual(created.locations, [
    { type: "desk", area: "Lisbon", buildingId: "Lisbon" },
  ]);
  assert.deepEqual(created.addresses, [
    { type: "work", locality: "Austin", region: "TX", formatted: "Austin, TX" },
  ]);
  assert.deepEqual(created.customSchemas, {
    Justworks: { startDate: "2026-01-05" },
  });
});

test("start date: the custom field is created once, and dates are written from the next sync", async () => {
  const live = setup({
    members: [jwMember("n", PROFILE)],
    users: [],
    schema: false,
  });
  await live.sync.fullSync();
  // Google may not know a field made seconds ago: this run's accounts go without it.
  assert.deepEqual(live.methods().slice(0, 2), [
    "saveUserSchemaFields",
    "createUser",
  ]);
  const created = live.calls.find((c) => c.method === "createUser")
    ?.args[0] as Record<string, unknown>;
  assert.equal(created.customSchemas, undefined);
  await live.sync.fullSync();
  await live.sync.fullSync();
  assert.equal(
    live.methods().filter((m) => m === "saveUserSchemaFields").length,
    1,
  );
  assert.equal(live.schemaChecks(), 2); // checked until found, then remembered

  const dry = setup({
    members: [jwMember("n", PROFILE)],
    users: [],
    schema: false,
    config: { dryRun: true },
  });
  await dry.sync.fullSync();
  assert.deepEqual(dry.methods(), []);
});

test("start date: without the scope, accounts are still made and it's a warning, not an error", async () => {
  const warnings: string[] = [];
  const { sync, calls } = setup({
    members: [jwMember("n", PROFILE)],
    users: [],
    schema: false,
    fail: (method) => method === "saveUserSchemaFields",
    logger: { ...silent, warn: (msg: string) => warnings.push(msg) },
  });
  const result = await sync.fullSync();
  await sync.fullSync();
  assert.deepEqual(result.errors, []);
  assert.equal(warnings.filter((w) => /start date/i.test(w)).length, 1);
  const created = calls.find((c) => c.method === "createUser")
    ?.args[0] as Record<string, unknown>;
  assert.equal(created.customSchemas, undefined);
  assert.deepEqual(created.locations, [
    { type: "desk", area: "Lisbon", buildingId: "Lisbon" },
  ]);
});

test("photo: copied only to accounts without one, never in a dry run or with SYNC_PHOTO=false", async () => {
  const members = [
    jwMember("a", { photo_url: "https://s3.amazonaws.com/a.jpg" }),
    jwMember("b", { photo_url: "https://s3.amazonaws.com/b.jpg" }),
    jwMember("c"),
  ];
  const users = [
    googleUser("ann.a@example.com", "a"),
    googleUser("ann.b@example.com", "b", {
      thumbnailPhotoUrl: "https://lh3.example/b",
    }),
    googleUser("ann.c@example.com", "c"),
  ];
  const live = setup({ members, users });
  await live.sync.fullSync();
  assert.deepEqual(
    live.calls.filter((c) => c.method === "copyPhoto").map((c) => c.args),
    [["ann.a@example.com", "https://s3.amazonaws.com/a.jpg"]],
  );
  for (const config of [{ dryRun: true }, { syncPhoto: false }]) {
    const off = setup({ members, users, config });
    await off.sync.fullSync();
    assert.ok(!off.methods().includes("copyPhoto"));
  }
});

test("photo: a failed copy is an error for that person, reported once", async () => {
  const { sync } = setup({
    members: [jwMember("a", { photo_url: "https://s3.amazonaws.com/a.jpg" })],
    users: [googleUser("ann.a@example.com", "a")],
    fail: (method) => method === "copyPhoto",
  });
  const result = await sync.fullSync();
  assert.deepEqual(
    result.errors.map((e) => e.error),
    ["Photo for ann.a@example.com: copyPhoto failed"],
  );
  assert.deepEqual((await sync.fullSync()).errors, []);
});

test("photo: none for an account whose creation failed", async () => {
  const { sync, methods } = setup({
    members: [jwMember("n", { photo_url: "https://s3.amazonaws.com/n.jpg" })],
    users: [],
    fail: (method) => method === "createUser",
  });
  const result = await sync.fullSync();
  assert.ok(!methods().includes("copyPhoto"));
  assert.equal(result.errors.length, 1);
});

/** YYYY-MM-DD, `days` from today (UTC). */
const day = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const mails = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "sendMail")
    .map((c) => ({ to: c.args[1], subject: c.args[2], text: c.args[3] }));
const recovery = { recoveryEmail: "ann.home@personal.example" };
const personal = (address: string) => ({
  emails: [{ type: "PERSONAL" as const, address }],
});

test("first day: the welcome email goes again on the start date, once", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("a", {
        start_date: day(0),
        ...personal("ann.home@personal.example"),
      }),
      jwMember("b", { start_date: day(1), ...personal("bo@personal.example") }),
    ],
    users: [
      googleUser("ann.a@example.com", "a", recovery),
      googleUser("ann.b@example.com", "b", {
        recoveryEmail: "bo@personal.example",
      }),
    ],
    config: { syncStartDate: "create", syncRecoveryEmail: "create" },
  });
  await sync.fullSync();
  await sync.fullSync();
  const sent = mails(calls);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "ann.home@personal.example");
  assert.match(String(sent[0].subject), /first day/i);
  assert.match(String(sent[0].text), /ann\.a@example\.com/);
});

test("first day: not again for an account created today, nor in a dry run or with welcome emails off", async () => {
  const users: GoogleUser[] = [];
  const created = setup({
    members: [
      jwMember("n", { start_date: day(0), ...personal("n@personal.example") }),
    ],
    users,
  });
  await created.sync.fullSync();
  // The next sync finds the account it just made.
  users.push(
    googleUser("ann.n@example.com", "n", {
      recoveryEmail: "n@personal.example",
    }),
  );
  await created.sync.fullSync();
  assert.equal(mails(created.calls).length, 1); // the new-account email only

  for (const config of [{ dryRun: true }, { welcomeEmailEnabled: false }]) {
    const off = setup({
      members: [jwMember("a", { start_date: day(0) })],
      users: [googleUser("ann.a@example.com", "a", recovery)],
      config: { ...config, syncStartDate: "create" },
    });
    await off.sync.fullSync();
    assert.deepEqual(mails(off.calls), []);
  }
});

const boss = googleUser("ann.m@example.com", "m");
const leaver = (lastDay: string) =>
  jwMember("a", { manager_id: "m", last_day: lastDay });

test("last day: the manager gets a generic notice 5 days ahead, once per last day", async () => {
  const notices = new SentNotices(
    join(await mkdtemp(join(tmpdir(), "notices-")), "notices.json"),
  );
  await notices.load();
  const lastDay = day(5);
  // Read on each sync, so the last day can change between runs.
  const members = [leaver(lastDay), jwMember("m")];
  const { sync, calls } = setup({
    members,
    users: [googleUser("ann.a@example.com", "a"), boss],
    notices,
  });
  await sync.fullSync();
  await sync.fullSync();
  let sent = mails(calls);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "ann.m@example.com");
  assert.match(String(sent[0].text), /someone on your team/i);
  // Generic: nothing that names the person or the day.
  assert.doesNotMatch(
    String(sent[0].subject) + String(sent[0].text),
    new RegExp(`Ann|ann\\.a|${lastDay}`),
  );
  members[0] = leaver(day(2)); // moved: a new notice
  await sync.fullSync();
  sent = mails(calls);
  assert.equal(sent.length, 2);
});

test("last day: none further out than 5 days, or already past", async () => {
  for (const lastDay of [day(6), day(-1)]) {
    const { sync, calls } = setup({
      members: [leaver(lastDay), jwMember("m")],
      users: [googleUser("ann.a@example.com", "a"), boss],
    });
    await sync.fullSync();
    assert.deepEqual(mails(calls), [], lastDay);
  }
});

test("last day: a notice that can't go is reported to the admins once", async () => {
  const { sync, calls } = setup({
    members: [leaver(day(1))],
    users: [googleUser("ann.a@example.com", "a")],
  });
  const first = await sync.fullSync();
  // Only the admins' error email, which names the problem.
  assert.deepEqual(
    mails(calls).map((m) => m.to),
    ["admin@example.com"],
  );
  assert.match(String(mails(calls)[0].text), /Last-day notice for ann\.a/);
  assert.deepEqual(
    first.errors.map((e) => e.error),
    [
      "Last-day notice for ann.a@example.com not sent: no active manager in Google",
    ],
  );
  assert.deepEqual((await sync.fullSync()).errors, []);
});

test("last day: no notice without an active manager in the sync, or to the person themselves", async () => {
  const cases = [
    {
      members: [leaver(day(1))],
      users: [googleUser("ann.a@example.com", "a")],
    },
    {
      members: [leaver(day(1)), jwMember("m")],
      users: [
        googleUser("ann.a@example.com", "a"),
        googleUser("ann.m@example.com", "m", { suspended: true }),
      ],
    },
    {
      members: [jwMember("a", { manager_id: "a", last_day: day(1) })],
      users: [googleUser("ann.a@example.com", "a")],
    },
  ];
  for (const c of cases) {
    const { sync, calls } = setup(c);
    await sync.fullSync();
    assert.deepEqual(
      mails(calls).filter((m) => m.to !== "admin@example.com"),
      [],
    );
  }
});

test("last day: more notices than MAX_DELETES_PER_SYNC sends none and reports it", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("a", { manager_id: "m", last_day: day(1) }),
      jwMember("b", { manager_id: "m", last_day: day(1) }),
      jwMember("m"),
    ],
    users: [
      googleUser("ann.a@example.com", "a"),
      googleUser("ann.b@example.com", "b"),
      boss,
    ],
    config: { maxDeletesPerSync: 1 },
  });
  const result = await sync.fullSync();
  assert.deepEqual(
    mails(calls).filter((m) => m.to === "ann.m@example.com"),
    [],
  );
  assert.ok(result.errors.some((e) => /last-day notices/i.test(e.error)));
});

test("last day: a dry run sends nothing but lists the notice for the admins", async () => {
  const history = new SyncHistory(
    join(await mkdtemp(join(tmpdir(), "sync-history-")), "history.json"),
  );
  await history.load();
  const { sync, calls } = setup({
    members: [leaver(day(1)), jwMember("m")],
    users: [googleUser("ann.a@example.com", "a"), boss],
    config: { dryRun: true },
    history,
  });
  await sync.fullSync();
  assert.deepEqual(mails(calls), []);
  assert.deepEqual(
    history.recent()[0].changes.filter((c) => c.type === "LAST_DAY_NOTICE"),
    [{ type: "LAST_DAY_NOTICE", email: "ann.a@example.com" }],
  );
});

test("last day: a restart doesn't send the same notice again", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "notices-")), "notices.json");
  const run = async () => {
    const notices = new SentNotices(path);
    await notices.load();
    const { sync, calls } = setup({
      members: [leaver(day(1)), jwMember("m")],
      users: [googleUser("ann.a@example.com", "a"), boss],
      notices,
    });
    await sync.fullSync();
    return mails(calls).length;
  };
  assert.equal(await run(), 1);
  assert.equal(await run(), 0);
});

test("groups: members go into a new group once Google can find it", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a"), jwMember("b")],
    users: [
      googleUser("ann.a@example.com", "a"),
      googleUser("ann.b@example.com", "b"),
    ],
    groupReadyAfter: 2,
  });
  const result = await sync.fullSync();
  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    calls
      .filter((c) => c.args[0] === ENG_GROUP)
      .map((c) => [c.method, c.args[1]]),
    [
      ["addGroupMember", "ann.a@example.com"],
      ["addGroupMember", "ann.b@example.com"],
    ],
  );
});

test("employee type: set as Google's Type of employee, keeping title and department", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("c", {
        is_contractor: true,
        job_title: "Lead",
        department: { id: "d1", name: "Engineering" },
      }),
    ],
    users: [
      googleUser("ann.c@example.com", "c", {
        organizations: [
          { title: "Lead", department: "Engineering", primary: true },
        ],
      }),
    ],
  });
  await sync.fullSync();
  const update = calls.find((c) => c.method === "updateUser");
  assert.deepEqual(update?.args[1], {
    organizations: [
      {
        title: "Lead",
        department: "Engineering",
        description: "Contractor",
        primary: true,
      },
    ],
  });
});

test("Justworks fields: added to Google's Justworks field set, then copied from the next sync", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("a", { justworks_fields: { "github username": "octo" } }),
    ],
    users: [googleUser("ann.a@example.com", "a")],
    config: { justworksPrivateFields: ["github username"] },
  });
  await sync.fullSync();
  const saved = calls.find((c) => c.method === "saveUserSchemaFields");
  assert.deepEqual(saved?.args, [
    [
      {
        fieldName: "githubUsername",
        displayName: "github username",
        fieldType: "STRING",
        readAccessType: "ADMINS_AND_SELF",
      },
    ],
  ]);
  assert.ok(!calls.some((c) => c.method === "updateUser"));

  await sync.fullSync();
  const update = calls.find((c) => c.method === "updateUser");
  assert.deepEqual(update?.args[1], {
    customSchemas: { Justworks: { githubUsername: "octo" } },
  });
});

test("Justworks fields: an update keeps the other values in the field set", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("a", {
        start_date: "2026-01-05",
        justworks_fields: { "github username": "new" },
      }),
    ],
    users: [
      googleUser("ann.a@example.com", "a", {
        customSchemas: {
          Justworks: { startDate: "2026-01-05", githubUsername: "old" },
        },
      }),
    ],
    config: { justworksPrivateFields: ["github username"] },
    schemaFields: {
      startDate: "ADMINS_AND_SELF",
      githubUsername: "ADMINS_AND_SELF",
    },
  });
  await sync.fullSync();
  const update = calls.find((c) => c.method === "updateUser");
  assert.deepEqual(update?.args[1], {
    customSchemas: {
      Justworks: { startDate: "2026-01-05", githubUsername: "new" },
    },
  });
});

test("Justworks fields: public ones are visible to everyone, and moving a label changes the field", async () => {
  const { sync, calls } = setup({
    members: [
      jwMember("a", {
        justworks_fields: { "github username": "octo", pronouns: "they" },
      }),
    ],
    users: [googleUser("ann.a@example.com", "a")],
    config: {
      justworksPublicFields: ["github username"],
      justworksPrivateFields: ["pronouns"],
    },
    schemaFields: {
      startDate: "ADMINS_AND_SELF",
      githubUsername: "ADMINS_AND_SELF", // was private
    },
  });
  await sync.fullSync();
  const saved = calls.find((c) => c.method === "saveUserSchemaFields");
  assert.deepEqual(saved?.args[0], [
    {
      fieldName: "pronouns",
      displayName: "pronouns",
      fieldType: "STRING",
      readAccessType: "ADMINS_AND_SELF",
    },
    {
      fieldName: "githubUsername",
      displayName: "github username",
      fieldType: "STRING",
      readAccessType: "ALL_DOMAIN_USERS",
    },
  ]);
});

test("groups: a hand-made group at a department group's address is reported, not created or changed", async () => {
  const { sync, calls } = setup({
    members: [jwMember("a")],
    users: [googleUser("ann.a@example.com", "a")],
    groups: { [ENG_GROUP]: ["someone@example.com"] },
    unmanaged: [ENG_GROUP],
  });
  const result = await sync.fullSync();
  assert.deepEqual(
    calls.filter((c) => /Group/.test(c.method)),
    [],
  );
  assert.ok(
    result.errors.some(
      (e) =>
        e.error.includes(ENG_GROUP) &&
        e.error.includes("Managed by jw-gws-sync"),
    ),
  );
});
