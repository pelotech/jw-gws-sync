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
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({
        cookie: "sess=abc; csrf=def",
        csrfToken: "csrf-token-value",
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
  assert.deepStrictEqual(capturedHeaders["X-CSRF-Token"], "csrf-token-value");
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
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({ cookie: "c", csrfToken: "t", companyId: "co" }),
    logger: silentLogger,
  });

  const member = await client.getMember("member_01abc");

  assert.deepStrictEqual(member.id, "member_01abc");
  assert.deepStrictEqual(member.given_name, "Example");
  assert.deepStrictEqual(member.family_name, "Employee");
  assert.deepStrictEqual(member.job_title, "Sr. SWE I");
  assert.deepStrictEqual(member.department?.id, "dept_eng");
  assert.deepStrictEqual(member.department?.name, "Engineering");
  assert.deepStrictEqual(member.manager?.id, "member_01mgr");
  assert.deepStrictEqual(member.office, "Seattle, WA");
  assert.deepStrictEqual(member.employment_start_date, "2026-02-02");
  assert.deepStrictEqual(member.employment_status, "ACTIVE");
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
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({ cookie: "c", csrfToken: "t", companyId: "co" }),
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
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({ cookie: "stale", csrfToken: "stale", companyId: "co" }),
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
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({ cookie: "c", csrfToken: "t", companyId: "co" }),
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
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({ cookie: "c", csrfToken: "t", companyId: "co" }),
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
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({ cookie: "c", csrfToken: "t", companyId: "co" }),
    logger: silentLogger,
  });

  await client.getMember("member_01abc");
  assert.deepStrictEqual(calls, 3);
});

test("client: sessionProvider is resolved fresh on every request", async (t) => {
  const sessions = [
    { cookie: "c1", csrfToken: "t1", companyId: "co" },
    { cookie: "c2", csrfToken: "t2", companyId: "co" },
  ];
  let callIndex = 0;
  const capturedHeaders: Record<string, string>[] = [];
  const fakeFetch: typeof fetch = (_input, init) => {
    capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
    return Promise.resolve(jsonResponse(stubAdminDetails()));
  };

  t.mock.method(globalThis, "fetch", fakeFetch);

  const client = new JustworksWebappClient({
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () => Promise.resolve(sessions[callIndex++]),
    logger: silentLogger,
  });

  await client.getMember("m1");
  await client.getMember("m2");

  assert.deepStrictEqual(capturedHeaders[0].Cookie, "c1");
  assert.deepStrictEqual(capturedHeaders[0]["X-CSRF-Token"], "t1");
  assert.deepStrictEqual(capturedHeaders[1].Cookie, "c2");
  assert.deepStrictEqual(capturedHeaders[1]["X-CSRF-Token"], "t2");
});

test("client: throws when sessionProvider returns null (no session)", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", () => {
    throw new Error("fetch should not be called");
  });
  const client = new JustworksWebappClient({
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

test("listCurrentMembers: two-phase fetch (list + per-member admin-details)", async (t) => {
  const capturedUrls: string[] = [];
  const fakeFetch: typeof fetch = (input) => {
    const url = String(input);
    capturedUrls.push(url);

    if (url.endsWith("/data/manage-people")) {
      return Promise.resolve(
        jsonResponse({
          members: [
            { member_id: "m1", member_status: "active" },
            { member_id: "m2", member_status: "active" },
            { member_id: "m3", member_status: "inactive" },
          ],
        }),
      );
    }
    const id = url.match(/members\/(m\d)\/admin-details/)?.[1] ?? "m?";
    return Promise.resolve(
      jsonResponse(
        stubAdminDetails({ member_id: id, first_name: id.toUpperCase() }),
      ),
    );
  };

  t.mock.method(globalThis, "fetch", fakeFetch);

  const client = new JustworksWebappClient({
    baseUrl: "https://api.payroll.justworks.com",
    sessionProvider: () =>
      Promise.resolve({ cookie: "c", csrfToken: "t", companyId: "co" }),
    logger: silentLogger,
  });

  const members = await client.listCurrentMembers();

  assert.deepStrictEqual(members.length, 2);
  assert.deepStrictEqual(members.map((m) => m.id).sort(), ["m1", "m2"]);
  assert.deepStrictEqual(
    capturedUrls[0],
    "https://api.payroll.justworks.com/data/manage-people",
  );
  assert.deepStrictEqual(capturedUrls.length, 3); // 1 list + 2 detail fetches
});
