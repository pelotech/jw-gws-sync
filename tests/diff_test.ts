import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeFieldDiff,
  computeSyncActions,
  toCanonical,
} from "../src/diff.ts";
import type { GoogleUser } from "../src/types/google.ts";
import type { CanonicalMember, FieldModes } from "../src/types/internal.ts";
import type { JustworksMember } from "../src/types/justworks.ts";

// --- Helpers ---

/** Justworks wins on every field (the sync's behavior before field settings). */
const ALWAYS: FieldModes = {
  syncName: "always",
  syncJobTitle: "always",
  syncDepartment: "always",
  syncWorkPhone: "always",
  syncRecoveryEmail: "always",
  syncOrgUnit: "always",
  syncManager: "always",
  syncLocation: "always",
  syncEmployeeId: "always",
  syncStartDate: "always",
  syncEmployeeType: "always",
  syncWorkAddress: "always",
};

function makeMember(overrides: Partial<JustworksMember> = {}): JustworksMember {
  return {
    id: "jw-001",
    given_name: "John",
    family_name: "Doe",
    emails: [],
    phones: [],
    employment_status: "ACTIVE",
    ...overrides,
  };
}

function makeCanonical(
  overrides: Partial<CanonicalMember> = {},
): CanonicalMember {
  return {
    justworksId: "jw-001",
    givenName: "John",
    familyName: "Doe",
    primaryEmail: "john.doe@example.com",
    orgUnitPath: "/",
    isActive: true,
    ...overrides,
  };
}

function makeGoogleUser(overrides: Partial<GoogleUser> = {}): GoogleUser {
  return {
    primaryEmail: "john.doe@example.com",
    name: { givenName: "John", familyName: "Doe" },
    suspended: false,
    orgUnitPath: "/",
    externalIds: [
      { type: "custom", customType: "justworks_id", value: "jw-001" },
    ],
    ...overrides,
  };
}

// --- toCanonical() tests ---

test("toCanonical: basic member conversion", () => {
  const member = makeMember({
    job_title: "Engineer",
    department: { id: "d-1", name: "Engineering" },
    phones: [{ type: "WORK", number: "+1234567890" }],
  });

  const result = toCanonical(member, "john.doe@example.com", "/Employees");

  assert.deepStrictEqual(result.justworksId, "jw-001");
  assert.deepStrictEqual(result.givenName, "John");
  assert.deepStrictEqual(result.familyName, "Doe");
  assert.deepStrictEqual(result.primaryEmail, "john.doe@example.com");
  assert.deepStrictEqual(result.workPhone, "+1234567890");
  assert.deepStrictEqual(result.jobTitle, "Engineer");
  assert.deepStrictEqual(result.department, "Engineering");
  assert.deepStrictEqual(result.orgUnitPath, "/Employees");
  assert.deepStrictEqual(result.isActive, true);
});

test("toCanonical: uses preferred_name as givenName", () => {
  const member = makeMember({
    given_name: "Jonathan",
    preferred_name: "Johnny",
  });

  const result = toCanonical(member, "john.doe@example.com", "/");
  assert.deepStrictEqual(result.givenName, "Johnny");
});

test("toCanonical: falls back to given_name when preferred_name is empty", () => {
  const member = makeMember({
    given_name: "Jonathan",
    preferred_name: "  ",
  });

  const result = toCanonical(member, "john.doe@example.com", "/");
  assert.deepStrictEqual(result.givenName, "Jonathan");
});

test("toCanonical: handles missing optional fields", () => {
  const member = makeMember();

  const result = toCanonical(member, "john.doe@example.com", "/");
  assert.deepStrictEqual(result.workPhone, undefined);
  assert.deepStrictEqual(result.jobTitle, undefined);
  assert.deepStrictEqual(result.department, undefined);
});

// --- computeFieldDiff() tests ---

test("computeFieldDiff: no changes returns empty object", () => {
  const member = makeCanonical();
  const gu = makeGoogleUser();

  const diff = computeFieldDiff(member, gu, ALWAYS);
  assert.deepStrictEqual(Object.keys(diff).length, 0);
});

test("computeFieldDiff: detects name change", () => {
  const member = makeCanonical({ givenName: "Johnny" });
  const gu = makeGoogleUser();

  const diff = computeFieldDiff(member, gu, ALWAYS);
  assert.deepStrictEqual(diff.givenName, "Johnny");
  assert.deepStrictEqual(diff.familyName, undefined);
});

test("computeFieldDiff: detects job title change", () => {
  const member = makeCanonical({ jobTitle: "Senior Engineer" });
  const gu = makeGoogleUser({
    organizations: [
      { title: "Engineer", department: undefined, primary: true },
    ],
  });

  const diff = computeFieldDiff(member, gu, ALWAYS);
  assert.deepStrictEqual(diff.jobTitle, "Senior Engineer");
});

test("computeFieldDiff: detects department change", () => {
  const member = makeCanonical({ department: "Product" });
  const gu = makeGoogleUser({
    organizations: [
      { title: undefined, department: "Engineering", primary: true },
    ],
  });

  const diff = computeFieldDiff(member, gu, ALWAYS);
  assert.deepStrictEqual(diff.department, "Product");
});

test("computeFieldDiff: detects org unit path change", () => {
  const member = makeCanonical({ orgUnitPath: "/Employees" });
  const gu = makeGoogleUser({ orgUnitPath: "/" });

  const diff = computeFieldDiff(member, gu, ALWAYS);
  assert.deepStrictEqual(diff.orgUnitPath, "/Employees");
});

test("computeFieldDiff: if-empty fills a blank field and keeps a set one", () => {
  const modes = {
    ...ALWAYS,
    syncRecoveryEmail: "if-empty",
    syncWorkPhone: "if-empty",
  } as const;
  const member = makeCanonical({
    recoveryEmail: "john@home.example",
    workPhone: "555-0100",
  });
  assert.deepStrictEqual(computeFieldDiff(member, makeGoogleUser(), modes), {
    recoveryEmail: "john@home.example",
    workPhone: "555-0100",
  });
  const own = makeGoogleUser({
    recoveryEmail: "john@chosen.example",
    phones: [{ value: "555-0199", type: "work" }],
  });
  assert.deepStrictEqual(computeFieldDiff(member, own, modes), {});
});

test("computeFieldDiff: create leaves an existing account's field alone", () => {
  const modes = {
    ...ALWAYS,
    syncOrgUnit: "create",
    syncName: "create",
  } as const;
  const member = makeCanonical({ givenName: "Johnny", orgUnitPath: "/" });
  const gu = makeGoogleUser({ orgUnitPath: "/Contractors" });
  assert.deepStrictEqual(computeFieldDiff(member, gu, modes), {});
});

// --- computeSyncActions() tests ---

test("computeSyncActions: new member creates CREATE action", () => {
  const members = [makeCanonical()];
  const googleUsers: GoogleUser[] = [];
  const protectedEmails = new Set<string>();

  const actions = computeSyncActions(
    members,
    googleUsers,
    protectedEmails,
    ALWAYS,
  );

  assert.deepStrictEqual(actions.length, 1);
  assert.deepStrictEqual(actions[0].type, "CREATE");
});

test("computeSyncActions: matching member with no changes creates NO_CHANGE", () => {
  const members = [makeCanonical()];
  const googleUsers = [makeGoogleUser()];
  const protectedEmails = new Set<string>();

  const actions = computeSyncActions(
    members,
    googleUsers,
    protectedEmails,
    ALWAYS,
  );

  assert.deepStrictEqual(actions.length, 1);
  assert.deepStrictEqual(actions[0].type, "NO_CHANGE");
});

test("computeSyncActions: matching member with field changes creates UPDATE", () => {
  const members = [makeCanonical({ givenName: "Johnny" })];
  const googleUsers = [makeGoogleUser()];
  const protectedEmails = new Set<string>();

  const actions = computeSyncActions(
    members,
    googleUsers,
    protectedEmails,
    ALWAYS,
  );

  assert.deepStrictEqual(actions.length, 1);
  assert.deepStrictEqual(actions[0].type, "UPDATE");
  if (actions[0].type === "UPDATE") {
    assert.deepStrictEqual(actions[0].changes.givenName, "Johnny");
  }
});

test("computeSyncActions: terminated member creates SUSPEND", () => {
  const members: CanonicalMember[] = []; // member no longer active in JW
  const googleUsers = [makeGoogleUser()];
  const protectedEmails = new Set<string>();

  const actions = computeSyncActions(
    members,
    googleUsers,
    protectedEmails,
    ALWAYS,
  );

  assert.deepStrictEqual(actions.length, 1);
  assert.deepStrictEqual(actions[0].type, "SUSPEND");
});

test("computeSyncActions: protected member creates SKIP_PROTECTED", () => {
  const members: CanonicalMember[] = [];
  const googleUsers = [makeGoogleUser()];
  const protectedEmails = new Set(["john.doe@example.com"]);

  const actions = computeSyncActions(
    members,
    googleUsers,
    protectedEmails,
    ALWAYS,
  );

  assert.deepStrictEqual(actions.length, 1);
  assert.deepStrictEqual(actions[0].type, "SKIP_PROTECTED");
});

test("computeSyncActions: suspended Google user with active JW member creates UPDATE to unsuspend", () => {
  const members = [makeCanonical()];
  const googleUsers = [makeGoogleUser({ suspended: true })];
  const protectedEmails = new Set<string>();

  const actions = computeSyncActions(
    members,
    googleUsers,
    protectedEmails,
    ALWAYS,
  );

  assert.deepStrictEqual(actions.length, 1);
  assert.deepStrictEqual(actions[0].type, "UPDATE");
  if (actions[0].type === "UPDATE") {
    assert.deepStrictEqual(actions[0].changes.suspended, false);
  }
});

test("computeSyncActions: Google user without externalId is not touched for suspend", () => {
  const members: CanonicalMember[] = [];
  const googleUsers = [
    makeGoogleUser({
      primaryEmail: "unmanaged@example.com",
      externalIds: undefined, // No justworks_id
    }),
  ];
  const protectedEmails = new Set<string>();

  const actions = computeSyncActions(
    members,
    googleUsers,
    protectedEmails,
    ALWAYS,
  );

  // Should not produce any SUSPEND action for this user
  assert.deepStrictEqual(actions.length, 0);
});

test("computeSyncActions: email fallback matching for bootstrapping", () => {
  const members = [makeCanonical({ justworksId: "jw-new" })];
  const googleUsers = [
    makeGoogleUser({
      externalIds: undefined, // No externalId yet
      primaryEmail: "john.doe@example.com",
    }),
  ];
  const protectedEmails = new Set<string>();

  const actions = computeSyncActions(
    members,
    googleUsers,
    protectedEmails,
    ALWAYS,
  );

  assert.deepStrictEqual(actions.length, 1);
  assert.deepStrictEqual(actions[0].type, "UPDATE");
  if (actions[0].type === "UPDATE") {
    // Should stamp the externalId
    assert.deepStrictEqual(actions[0].changes.externalId, "jw-new");
  }
});

test("computeSyncActions: already suspended Google user is not re-suspended", () => {
  const members: CanonicalMember[] = [];
  const googleUsers = [
    makeGoogleUser({
      suspended: true,
    }),
  ];
  const protectedEmails = new Set<string>();

  const actions = computeSyncActions(
    members,
    googleUsers,
    protectedEmails,
    ALWAYS,
  );

  // Already suspended, should not produce a SUSPEND action
  assert.deepStrictEqual(actions.length, 0);
});

test("toCanonical: a work phone with a country code but no + gets one", () => {
  const phone = (number: string) =>
    toCanonical(
      makeMember({ phones: [{ type: "WORK", number }] }),
      "a@example.com",
      "/",
    ).workPhone;
  assert.equal(phone("50377378743"), "+50377378743"); // El Salvador, 11 digits
  assert.equal(phone("44 20 7946 0958"), "+442079460958");
  assert.equal(phone("0049 30 1234567"), "+49301234567"); // 00 dialling prefix
  assert.equal(phone("+1 231 670 3764"), "+1 231 670 3764"); // already has one
  assert.equal(phone("2316703764"), "2316703764"); // US, 10 digits
  assert.equal(phone("(231) 670-3764"), "(231) 670-3764");
  assert.equal(phone("ext. 123456789012"), "ext. 123456789012"); // not just a number
});

test("toCanonical: contractors and limited access employees are Contractor, everyone else FTE", () => {
  const type = (over: Partial<JustworksMember>) =>
    toCanonical(makeMember(over), "a@example.com", "/").employeeType;
  assert.equal(type({}), "FTE");
  assert.equal(type({ limited_access: true }), "Contractor");
  assert.equal(type({ is_contractor: true }), "Contractor");
});

test("computeFieldDiff: the type of employee follows Justworks", () => {
  const gu = makeGoogleUser({
    organizations: [{ title: "Engineer", description: "FTE", primary: true }],
  });
  assert.deepEqual(
    computeFieldDiff(
      makeCanonical({ jobTitle: "Engineer", employeeType: "FTE" }),
      gu,
      ALWAYS,
    ),
    {},
  );
  assert.equal(
    computeFieldDiff(
      makeCanonical({ jobTitle: "Engineer", employeeType: "Contractor" }),
      gu,
      ALWAYS,
    ).employeeType,
    "Contractor",
  );
});
