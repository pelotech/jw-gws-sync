/** Unit tests for the webapp-mode Justworks client. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { retryPolicy } from "../src/clients/http.ts";
import {
  JustworksBotCheckError,
  JustworksSessionExpiredError,
  JustworksWebappClient,
} from "../src/clients/justworks_webapp.ts";

retryPolicy.baseDelayMs = 0;

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

/** Minimal admin-details response the mapper expects. */
function stubAdminDetails(overrides: Record<string, unknown> = {}) {
  return {
    member_id: "member_01abc",
    first_name: "Example",
    last_name: "Employee",
    preferred_name: "",
    desk_title: "Sr. SWE I",
    department_id: "dept_eng",
    department_name: "Engineering",
    manager_member_id: "member_01mgr",
    start_date: "2026-02-02",
    email_work: "example.employee@example.com",
    user_email: "example.employee.personal@example.com",
    phone_cell: "5555555555",
    phone_home: "",
    phone_office: "",
    member_status: "active",
    termination_status: null,
    office: { name: "Seattle, WA" },
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("getMember: hits /data/members/:id/admin-details with the right auth headers", async (t) => {
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  const fakeFetch: typeof fetch = (input, init) => {
    capturedUrl = String(input);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    return Promise.resolve(jsonResponse(stubAdminDetails()));
  };

  t.mock.method(globalThis, "fetch", fakeFetch);

  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({
        cookie: "sess=abc; csrf=def",
        companyId: "company_01xyz",
      }),
    logger: silentLogger,
  });

  await client.getMember("member_01abc");

  assert.deepStrictEqual(
    capturedUrl,
    "https://api.payroll.justworks.com/data/members/member_01abc/admin-details",
  );
  assert.deepStrictEqual(capturedHeaders.Cookie, "sess=abc; csrf=def");
  assert.equal("X-CSRF-Token" in capturedHeaders, false);
  assert.deepStrictEqual(
    capturedHeaders["X-Active-Company-Id"],
    "company_01xyz",
  );
});

test("getMember: maps admin-details payload to JustworksMember shape", async (t) => {
  const fakeFetch: typeof fetch = () =>
    Promise.resolve(jsonResponse(stubAdminDetails()));

  t.mock.method(globalThis, "fetch", fakeFetch);

  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    logger: silentLogger,
  });

  const member = await client.getMember("member_01abc");

  assert.deepStrictEqual(member.id, "member_01abc");
  assert.deepStrictEqual(member.given_name, "Example");
  assert.deepStrictEqual(member.family_name, "Employee");
  assert.deepStrictEqual(member.job_title, "Sr. SWE I");
  assert.deepStrictEqual(member.department?.id, "dept_eng");
  assert.deepStrictEqual(member.department?.name, "Engineering");
  assert.deepStrictEqual(member.employment_status, "ACTIVE");
  assert.deepStrictEqual(member.manager_id, "member_01mgr");
  assert.equal(member.is_contractor, undefined);
  assert.deepStrictEqual(
    member.emails.find((e) => e.type === "WORK")?.address,
    "example.employee@example.com",
  );
  assert.deepStrictEqual(
    member.emails.find((e) => e.type === "PERSONAL")?.address,
    "example.employee.personal@example.com",
  );
  assert.deepStrictEqual(
    member.phones.find((p) => p.type === "MOBILE")?.number,
    "5555555555",
  );
});

test("getMember: terminated member maps to TERMINATED status", async (t) => {
  const fakeFetch: typeof fetch = () =>
    Promise.resolve(
      jsonResponse(
        stubAdminDetails({
          member_status: "inactive",
          termination_status: "voluntary",
        }),
      ),
    );

  t.mock.method(globalThis, "fetch", fakeFetch);

  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    logger: silentLogger,
  });

  const member = await client.getMember("member_01abc");
  assert.deepStrictEqual(member.employment_status, "TERMINATED");
});

test("getMember: 401 throws JustworksSessionExpiredError", async (t) => {
  const fakeFetch: typeof fetch = () =>
    Promise.resolve(new Response("Unauthorized", { status: 401 }));

  t.mock.method(globalThis, "fetch", fakeFetch);

  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({ cookie: "stale", companyId: "co" }),
    logger: silentLogger,
  });

  await assert.rejects(
    () => client.getMember("member_01abc"),
    JustworksSessionExpiredError,
  );
});

test("getMember: HTML response throws JustworksBotCheckError (no retry)", async (t) => {
  let calls = 0;
  const fakeFetch: typeof fetch = () => {
    calls++;
    return Promise.resolve(
      new Response("<html><body>Checking your browser...</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
  };

  t.mock.method(globalThis, "fetch", fakeFetch);

  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    logger: silentLogger,
  });

  await assert.rejects(
    () => client.getMember("member_01abc"),
    JustworksBotCheckError,
  );
  assert.deepStrictEqual(calls, 1);
});

test("getMember: retries 429 honoring Retry-After, then succeeds", async (t) => {
  let calls = 0;
  const fakeFetch: typeof fetch = () => {
    calls++;
    if (calls === 1) {
      return Promise.resolve(
        new Response("slow down", {
          status: 429,
          headers: { "Retry-After": "0" },
        }),
      );
    }
    return Promise.resolve(jsonResponse(stubAdminDetails()));
  };

  t.mock.method(globalThis, "fetch", fakeFetch);

  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    logger: silentLogger,
  });

  const member = await client.getMember("member_01abc");
  assert.deepStrictEqual(member.id, "member_01abc");
  assert.deepStrictEqual(calls, 2);
});

test("getMember: retries 5xx with backoff, then succeeds", async (t) => {
  let calls = 0;
  const fakeFetch: typeof fetch = () => {
    calls++;
    if (calls < 3) {
      return Promise.resolve(new Response("boom", { status: 503 }));
    }
    return Promise.resolve(jsonResponse(stubAdminDetails()));
  };

  t.mock.method(globalThis, "fetch", fakeFetch);

  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    logger: silentLogger,
  });

  await client.getMember("member_01abc");
  assert.deepStrictEqual(calls, 3);
});

test("client: sessionProvider is resolved fresh on every request", async (t) => {
  const sessions = [
    { cookie: "c1", companyId: "co" },
    { cookie: "c2", companyId: "co" },
  ];
  let callIndex = 0;
  const capturedHeaders: Record<string, string>[] = [];
  const fakeFetch: typeof fetch = (_input, init) => {
    capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
    return Promise.resolve(jsonResponse(stubAdminDetails()));
  };

  t.mock.method(globalThis, "fetch", fakeFetch);

  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve(sessions[callIndex++]),
    logger: silentLogger,
  });

  await client.getMember("m1");
  await client.getMember("m2");

  assert.deepStrictEqual(capturedHeaders[0].Cookie, "c1");
  assert.deepStrictEqual(capturedHeaders[1].Cookie, "c2");
});

test("client: throws when sessionProvider returns null (no session)", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", () => {
    throw new Error("fetch should not be called");
  });
  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve(null),
    logger: silentLogger,
  });

  await assert.rejects(
    () => client.getMember("m1"),
    (e) =>
      e instanceof JustworksSessionExpiredError &&
      /No webapp session/.test(e.message),
  );
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("listCurrentMembers: reads employees and contractors from the directory, never admins or leavers", async (t) => {
  const capturedUrls: string[] = [];
  const group = (...ids: string[]) => ({
    count: ids.length,
    departments: [
      {
        name: "Eng",
        members: ids.map((member_id) => ({
          member_id,
          status: "",
          member_type:
            member_id === "m2" ? "INTERNATIONAL_EMPLOYEE" : "employee",
        })),
      },
      { name: "Empty", members: null },
    ],
  });
  t.mock.method(globalThis, "fetch", (input: string | URL | Request) => {
    const url = String(input);
    capturedUrls.push(url);
    if (url.endsWith("/data/companies/co%2F1/manage-people")) {
      return Promise.resolve(
        jsonResponse({
          employees: group("m1", "m2"),
          contractors: group("c1"),
          third_party_admins: group("t1"),
          terminated_members: group("x1"),
        }),
      );
    }
    const id = url.match(/members\/(\w+)\/admin-details/)?.[1] ?? "?";
    return Promise.resolve(jsonResponse(stubAdminDetails({ member_id: id })));
  });

  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co/1" }),
    logger: silentLogger,
  });
  const members = await client.listCurrentMembers();

  assert.deepStrictEqual(
    members.map((m) => [m.id, m.limited_access]),
    [
      ["m1", undefined],
      ["m2", true], // an international employee: "limited access"
    ],
  );
  assert.deepStrictEqual(capturedUrls.slice(1), [
    "https://api.payroll.justworks.com/data/members/m1/admin-details",
    "https://api.payroll.justworks.com/data/members/m1/work-history",
    "https://api.payroll.justworks.com/data/members/m2/admin-details",
    "https://api.payroll.justworks.com/data/members/m2/work-history",
    // A contractor without a work-email note is looked up, then skipped.
    "https://api.payroll.justworks.com/data/members/c1/admin-notes",
    "https://api.payroll.justworks.com/data/members/c1/admin-details",
  ]);
});

test("reads send the web app's Origin and Referer", async (t) => {
  let headers: Record<string, string> = {};
  t.mock.method(globalThis, "fetch", (_: unknown, init?: RequestInit) => {
    headers = (init?.headers ?? {}) as Record<string, string>;
    return Promise.resolve(jsonResponse(stubAdminDetails()));
  });
  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    logger: silentLogger,
  });
  await client.getMember("m1");
  assert.equal(headers.Origin, "https://payroll.justworks.com");
  assert.equal(headers.Referer, "https://payroll.justworks.com/");
});

test("saveCookie gets the merged cookie header when a response rotates cookies", async (t) => {
  const responses = [
    new Response(JSON.stringify(stubAdminDetails()), {
      headers: [
        ["content-type", "application/json"],
        ["set-cookie", "jw_gsid_prod=new; Path=/"],
        ["set-cookie", "jw_ls_prod=ls; Path=/"],
      ],
    }),
    jsonResponse(stubAdminDetails()),
  ];
  t.mock.method(globalThis, "fetch", () => Promise.resolve(responses.shift()));
  const saved: string[] = [];
  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({ cookie: "a=1; jw_gsid_prod=old", companyId: "co" }),
    saveCookie: async (cookie) => {
      saved.push(cookie);
    },
    logger: silentLogger,
  });
  await client.getMember("m1");
  await client.getMember("m1"); // no Set-Cookie: nothing saved
  assert.deepStrictEqual(saved, ["a=1; jw_gsid_prod=new; jw_ls_prod=ls"]);
});

function reauthClient(opts: {
  statuses: number[];
  reauthenticate: () => Promise<boolean>;
  session?: () => Promise<{ cookie: string; companyId: string } | null>;
}) {
  const statuses = [...opts.statuses];
  const fetchMock = { calls: 0 };
  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider:
      opts.session ?? (() => Promise.resolve({ cookie: "c", companyId: "co" })),
    reauthenticate: opts.reauthenticate,
    logger: silentLogger,
  });
  const respond = () => {
    fetchMock.calls++;
    const status = statuses.shift() ?? 200;
    return Promise.resolve(
      status === 200
        ? jsonResponse(stubAdminDetails())
        : new Response(null, { status }),
    );
  };
  return { client, respond, fetchMock };
}

test("a 401 signs in again once and retries the request", async (t) => {
  let reauths = 0;
  const { client, respond, fetchMock } = reauthClient({
    statuses: [401, 200],
    reauthenticate: async () => {
      reauths++;
      return true;
    },
  });
  t.mock.method(globalThis, "fetch", respond);
  const member = await client.getMember("m1");
  assert.equal(member.id, "member_01abc");
  assert.equal(reauths, 1);
  assert.equal(fetchMock.calls, 2);
});

test("when signing in again isn't possible, a 401 is still a session-expired error", async (t) => {
  const { client, respond } = reauthClient({
    statuses: [403],
    reauthenticate: async () => false,
  });
  t.mock.method(globalThis, "fetch", respond);
  await assert.rejects(client.getMember("m1"), JustworksSessionExpiredError);
});

test("a second 401 after signing in again is not retried again", async (t) => {
  let reauths = 0;
  const { client, respond } = reauthClient({
    statuses: [401, 401, 200],
    reauthenticate: async () => {
      reauths++;
      return true;
    },
  });
  t.mock.method(globalThis, "fetch", respond);
  await assert.rejects(client.getMember("m1"), JustworksSessionExpiredError);
  assert.equal(reauths, 1);
});

test("no stored session signs in first", async (t) => {
  let signedIn = false;
  const { client, respond } = reauthClient({
    statuses: [200],
    session: async () => (signedIn ? { cookie: "c", companyId: "co" } : null),
    reauthenticate: async () => {
      signedIn = true;
      return true;
    },
  });
  t.mock.method(globalThis, "fetch", respond);
  assert.equal((await client.getMember("m1")).id, "member_01abc");
});

test("requests that hit a 401 together share one sign-in", async (t) => {
  let reauths = 0;
  const { client, respond } = reauthClient({
    statuses: [401, 401, 200, 200],
    reauthenticate: async () => {
      reauths++;
      await new Promise((r) => setTimeout(r, 10));
      return true;
    },
  });
  t.mock.method(globalThis, "fetch", respond);
  const both = await Promise.all([
    client.getMember("m1"),
    client.getMember("m2"),
  ]);
  assert.equal(both.length, 2);
  assert.equal(reauths, 1);
});

test("a first directory read with no stored session signs in and uses the new company", async (t) => {
  const urls: string[] = [];
  let session: { cookie: string; companyId: string } | null = null;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    return Promise.resolve(
      url.endsWith("/manage-people")
        ? jsonResponse({ employees: { departments: [] } })
        : jsonResponse(stubAdminDetails()),
    );
  });
  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: async () => session,
    reauthenticate: async () => {
      session = { cookie: "c", companyId: "company_1" };
      return true;
    },
    logger: silentLogger,
  });
  await client.listCurrentMembers();
  assert.deepStrictEqual(urls, [
    "https://api.payroll.justworks.com/data/companies/company_1/manage-people",
  ]);
});

test("listCurrentMembers: a contractor's work email comes from their work-email note; others are skipped", async (t) => {
  const warnings: unknown[] = [];
  const group = (...ids: string[]) => ({
    count: ids.length,
    departments: [
      { name: "Eng", members: ids.map((member_id) => ({ member_id })) },
    ],
  });
  const notes: Record<string, { title: string; value: string }[]> = {
    // Only the note named "work-email" counts, whatever else mentions an address.
    c1: [
      { title: "Other", value: "old.ana@example.com" },
      { title: " Work-Email ", value: " Ana.Lima@Example.com " },
    ],
    c2: [{ title: "Other", value: "bob@example.com" }],
    c3: [{ title: "work-email", value: "bob@gmail.com" }],
  };
  t.mock.method(globalThis, "fetch", (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/manage-people")) {
      return Promise.resolve(
        jsonResponse({
          employees: group("m1"),
          contractors: group("c1", "c2", "c3"),
        }),
      );
    }
    const [, id, path] = url.match(/members\/(\w+)\/([\w-]+)/) ?? [];
    if (path === "admin-notes") {
      return Promise.resolve(jsonResponse({ admin_notes: notes[id] ?? [] }));
    }
    return Promise.resolve(
      jsonResponse(stubAdminDetails({ member_id: id, email_work: "" })),
    );
  });

  const client = new JustworksWebappClient({
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    logger: { ...silentLogger, warn: (msg: string) => warnings.push(msg) },
  });
  const members = await client.listCurrentMembers();

  assert.deepStrictEqual(
    members.map((m) => [m.id, m.is_contractor]),
    [
      ["m1", undefined],
      ["c1", true],
    ],
  );
  assert.deepStrictEqual(
    members[1].emails.find((e) => e.type === "WORK")?.address,
    "ana.lima@example.com",
  );
  assert.equal(warnings.length, 2);
});

test("getMember: office, employee ID, start date and photo", async (t) => {
  let next: Record<string, unknown> = stubAdminDetails({
    office: { name: "Lisbon" },
    location: { name: "Portugal", country_code: "PT" },
    company_assigned_id: "E7",
    start_date: "2026-01-05",
    profile_picture_url: "https://s3.amazonaws.com/p.jpg?sig=x",
  });
  t.mock.method(globalThis, "fetch", () => Promise.resolve(jsonResponse(next)));
  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    logger: silentLogger,
  });
  const m = await client.getMember("m1");
  assert.deepEqual(
    [m.office, m.employee_id, m.start_date, m.photo_url],
    ["Lisbon", "E7", "2026-01-05", "https://s3.amazonaws.com/p.jpg?sig=x"],
  );
  next = stubAdminDetails({
    office: null,
    location: { name: "Portugal" },
    company_assigned_id: "",
    profile_picture_url: "",
  });
  const bare = await client.getMember("m1");
  assert.deepEqual(
    [bare.office, bare.employee_id, bare.photo_url],
    [undefined, undefined, undefined],
  );
});

test("getMember: a start date that isn't YYYY-MM-DD is dropped", async (t) => {
  t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(
      jsonResponse(stubAdminDetails({ start_date: "01/05/2026" })),
    ),
  );
  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    logger: silentLogger,
  });
  assert.equal((await client.getMember("m1")).start_date, undefined);
});

/** YYYY-MM-DD (UTC), `days` from today. */
const day = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test("getMember: a scheduled leaver stays active through their last day", async (t) => {
  let details: Record<string, unknown> = {};
  t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(jsonResponse(stubAdminDetails(details))),
  );
  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    logger: silentLogger,
  });
  const status = async (lastDay: unknown, isTerminated = false) => {
    details = {
      is_terminated: isTerminated,
      termination_status: { primary_email: "x@example.com", last_day: lastDay },
    };
    return (await client.getMember("m1")).employment_status;
  };
  assert.equal(await status(day(3)), "ACTIVE");
  assert.equal((await client.getMember("m1")).last_day, day(3));
  assert.equal(await status(day(0)), "ACTIVE"); // their last day itself
  assert.equal(await status(day(-1)), "ACTIVE"); // still the last day west of UTC
  assert.equal(await status(day(-2)), "TERMINATED");
  assert.equal(await status(undefined), "TERMINATED"); // ending, with no date
  assert.equal(await status(day(3), true), "TERMINATED");
});

test("listCurrentMembers: listed Justworks fields come from employees' custom fields and contractors' notes", async (t) => {
  const group = (...ids: string[]) => ({
    departments: [
      { name: "Eng", members: ids.map((member_id) => ({ member_id })) },
    ],
  });
  t.mock.method(globalThis, "fetch", (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/manage-people")) {
      return Promise.resolve(
        jsonResponse({ employees: group("m1"), contractors: group("c1") }),
      );
    }
    if (url.endsWith("/m1/custom-fields")) {
      return Promise.resolve(
        jsonResponse([
          { label: "GitHub Username", values: [" octo "] },
          { label: "T-shirt size", values: ["M"] }, // not listed: not read
          { label: "Pronouns", values: [] },
        ]),
      );
    }
    if (url.endsWith("/c1/admin-notes")) {
      return Promise.resolve(
        jsonResponse({
          admin_notes: [
            { title: "work-email", value: "cee@example.com" },
            { title: "github username", value: "cee-gh" },
          ],
        }),
      );
    }
    const id = url.match(/members\/(\w+)\/admin-details/)?.[1] ?? "?";
    return Promise.resolve(jsonResponse(stubAdminDetails({ member_id: id })));
  });
  const client = new JustworksWebappClient({
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    justworksFields: ["github username", "pronouns"],
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    logger: silentLogger,
  });
  const members = await client.listCurrentMembers();
  assert.deepEqual(
    members.map((m) => [m.id, m.justworks_fields]),
    [
      ["m1", { "github username": "octo" }],
      ["c1", { "github username": "cee-gh" }],
    ],
  );
});

test("listCurrentMembers: office from the current position, else Remote; home city with state or country", async (t) => {
  const group = (...ids: string[]) => ({
    count: ids.length,
    departments: [
      { name: "Eng", members: ids.map((member_id) => ({ member_id })) },
    ],
  });
  const position: Record<string, Record<string, unknown> | number> = {
    e1: { office_id: "o1", office_name: "Seattle, WA" },
    e2: { office_id: "o2", office_name: null }, // name only in the company's list
    e3: { office_id: "", office_name: "" }, // none set
    c1: 404, // contractors may have no work history
  };
  const home: Record<string, Record<string, unknown>> = {
    e1: {
      address: { home_address: { city: "Austin", state: "TX" } },
      location: { name: "United States" },
    },
    e2: {
      address: { home_address: { city: "Bilbao", state: "" } },
      location: { name: "Spain" },
    },
  };
  t.mock.method(globalThis, "fetch", (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/manage-people")) {
      return Promise.resolve(
        jsonResponse({
          employees: group("e1", "e2", "e3"),
          contractors: group("c1"),
        }),
      );
    }
    if (url.endsWith("/data/companies/co")) {
      return Promise.resolve(
        jsonResponse({ offices: [{ office_id: "o2", name: "Lisbon" }] }),
      );
    }
    const [, id, path] = url.match(/members\/(\w+)\/([\w-]+)/) ?? [];
    if (path === "work-history") {
      const p = position[id];
      return Promise.resolve(
        typeof p === "number"
          ? jsonResponse({}, p)
          : jsonResponse({ current_position: p, compensation: { pay: 1 } }),
      );
    }
    if (path === "admin-notes") {
      return Promise.resolve(
        jsonResponse({
          admin_notes: [{ title: "work-email", value: "c1@example.com" }],
        }),
      );
    }
    return Promise.resolve(
      jsonResponse(
        stubAdminDetails({ member_id: id, office: null, ...home[id] }),
      ),
    );
  });
  const client = new JustworksWebappClient({
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve({ cookie: "c", companyId: "co" }),
    emailDomain: "example.com",
    contractorEmailNote: "work-email",
    logger: silentLogger,
  });
  const members = await client.listCurrentMembers();
  assert.deepStrictEqual(
    members.map((m) => [m.id, m.office, m.home_city, m.home_region]),
    [
      ["e1", "Seattle, WA", "Austin", "TX"],
      ["e2", "Lisbon", "Bilbao", "Spain"],
      ["e3", "Remote (work from home)", undefined, undefined],
      ["c1", "Remote (work from home)", undefined, undefined],
    ],
  );
});
