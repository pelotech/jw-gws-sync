import assert from "node:assert/strict";
import { test } from "node:test";
import { EmailGenerator } from "../src/email.ts";
import type { GoogleUser } from "../src/types/google.ts";
import type { JustworksMember } from "../src/types/justworks.ts";

// --- Helpers ---

function makeMember(overrides: Partial<JustworksMember> = {}): JustworksMember {
  return {
    id: "jw-001",
    given_name: "John",
    family_name: "Doe",
    emails: [],
    phones: [],
    employment_start_date: "2024-01-01",
    employment_status: "ACTIVE",
    ...overrides,
  };
}

/** Stub GoogleWorkspaceClient that returns users from a predefined map. */
function makeStubGws(existingEmails: string[] = []) {
  const emailSet = new Set(existingEmails.map((e) => e.toLowerCase()));
  return {
    getUser(email: string): Promise<GoogleUser | null> {
      if (emailSet.has(email.toLowerCase())) {
        return Promise.resolve({
          primaryEmail: email,
          name: { givenName: "Existing", familyName: "User" },
          suspended: false,
          orgUnitPath: "/",
        });
      }
      return Promise.resolve(null);
    },
    // Unused stubs to satisfy the type
    listUsers: () => Promise.resolve([]),
    listGroups: () => Promise.resolve([]),
    listGroupMembers: () => Promise.resolve([]),
    createUser: () => Promise.resolve({} as GoogleUser),
    updateUser: () => Promise.resolve({} as GoogleUser),
    suspendUser: () => Promise.resolve(),
    createGroup: () => Promise.resolve({} as never),
    deleteGroup: () => Promise.resolve(),
    addGroupMember: () => Promise.resolve(),
    removeGroupMember: () => Promise.resolve(),
  };
}

const noopLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

// --- normalize() tests ---

test("normalize: strips diacritics", () => {
  assert.deepStrictEqual(EmailGenerator.normalize("José"), "jose");
  assert.deepStrictEqual(EmailGenerator.normalize("François"), "francois");
  assert.deepStrictEqual(EmailGenerator.normalize("Ñoño"), "nono");
});

test("normalize: replaces spaces and hyphens with dots", () => {
  assert.deepStrictEqual(EmailGenerator.normalize("Mary Jane"), "mary.jane");
  assert.deepStrictEqual(
    EmailGenerator.normalize("O'Brien-Smith"),
    "obrien.smith",
  );
  assert.deepStrictEqual(EmailGenerator.normalize("Anna-Marie"), "anna.marie");
});

test("normalize: removes special characters", () => {
  assert.deepStrictEqual(EmailGenerator.normalize("John (Jr.)"), "john.jr");
  assert.deepStrictEqual(EmailGenerator.normalize("Test!!!"), "test");
});

test("normalize: handles uppercase", () => {
  assert.deepStrictEqual(EmailGenerator.normalize("JOHN"), "john");
  assert.deepStrictEqual(EmailGenerator.normalize("McFly"), "mcfly");
});

test("normalize: handles empty and whitespace", () => {
  assert.deepStrictEqual(EmailGenerator.normalize(""), "");
  assert.deepStrictEqual(EmailGenerator.normalize("  "), "");
});

// --- resolveEmail() tests ---

test("resolveEmail: uses work email when matching domain", async () => {
  const gws = makeStubGws();
  const gen = new EmailGenerator("example.com", gws as never, noopLogger);

  const member = makeMember({
    emails: [
      { type: "PERSONAL", address: "john@gmail.com" },
      { type: "WORK", address: "john.doe@example.com" },
    ],
  });

  const email = await gen.resolveEmail(member);
  assert.deepStrictEqual(email, "john.doe@example.com");
});

test("resolveEmail: ignores work email on different domain", async () => {
  const gws = makeStubGws();
  const gen = new EmailGenerator("example.com", gws as never, noopLogger);

  const member = makeMember({
    emails: [{ type: "WORK", address: "john@other.com" }],
  });

  const email = await gen.resolveEmail(member);
  assert.deepStrictEqual(email, "john.doe@example.com");
});

test("resolveEmail: generates from name when no work email", async () => {
  const gws = makeStubGws();
  const gen = new EmailGenerator("example.com", gws as never, noopLogger);

  const member = makeMember({
    given_name: "Jane",
    family_name: "Smith",
    emails: [{ type: "PERSONAL", address: "jane@gmail.com" }],
  });

  const email = await gen.resolveEmail(member);
  assert.deepStrictEqual(email, "jane.smith@example.com");
});

test("resolveEmail: conflict resolution appends numbers", async () => {
  const gws = makeStubGws(["john.doe@example.com"]);
  const gen = new EmailGenerator("example.com", gws as never, noopLogger);

  const member = makeMember({ id: "jw-002" });

  const email = await gen.resolveEmail(member);
  assert.deepStrictEqual(email, "john.doe2@example.com");
});

test("resolveEmail: conflict resolution tries middle initial first", async () => {
  const gws = makeStubGws(["john.doe@example.com"]);
  const gen = new EmailGenerator("example.com", gws as never, noopLogger);

  const member = makeMember({
    id: "jw-003",
    preferred_name: "John M. Doe",
  });

  const email = await gen.resolveEmail(member);
  assert.deepStrictEqual(email, "john.m.doe@example.com");
});

test("resolveEmail: batch cache prevents duplicates within same batch", async () => {
  const gws = makeStubGws();
  const gen = new EmailGenerator("example.com", gws as never, noopLogger);

  const member1 = makeMember({ id: "jw-001" });
  const member2 = makeMember({ id: "jw-002" });

  const email1 = await gen.resolveEmail(member1);
  const email2 = await gen.resolveEmail(member2);

  assert.deepStrictEqual(email1, "john.doe@example.com");
  assert.deepStrictEqual(email2, "john.doe2@example.com");
});

test("resolveEmail: resetBatchCache clears the cache", async () => {
  const gws = makeStubGws();
  const gen = new EmailGenerator("example.com", gws as never, noopLogger);

  const member1 = makeMember({ id: "jw-001" });
  await gen.resolveEmail(member1);

  gen.resetBatchCache();

  // Same name should now resolve to the same email since cache is cleared
  const member2 = makeMember({ id: "jw-002" });
  const email2 = await gen.resolveEmail(member2);
  assert.deepStrictEqual(email2, "john.doe@example.com");
});
