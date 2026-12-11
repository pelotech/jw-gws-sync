import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { LoginError, WebappLogin } from "../src/webapp/login.ts";
import { totp } from "../src/webapp/totp.ts";

const API = "https://api.payroll.justworks.com";
const OKTA = "https://login.justworks.com";
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // gitleaks:allow (public RFC 6238 test seed)
const NOW = 1_800_000_000_000;

type Factor = { label: string; id: string; type: string; methodType?: string };
const PASSWORD: Factor = {
  label: "Password",
  id: "aut-pw",
  type: "password",
  methodType: "password",
};
const GOOGLE: Factor = {
  label: "Google Authenticator",
  id: "aut-otp",
  type: "app",
  methodType: "otp",
};
const PHONE: Factor = {
  label: "Phone",
  id: "aut-phone",
  type: "phone",
  methodType: "sms",
};

interface Scenario {
  factors?: Factor[]; // offered after identify
  passwordFirst?: boolean; // offer the password, then `factors`
  botCheck?: boolean;
  companies?: string[];
}

/** A fake Okta + Justworks API behind the stubbed fetch; records what was sent. */
function fakeJustworks(t: TestContext, s: Scenario) {
  const sent: { method: string; url: string; body: string; cookie: string }[] =
    [];
  let passwordDone = false;
  let current: Factor | undefined;
  const ion = (body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/ion+json", ...headers },
    });
  const select = (factors: Factor[]) =>
    ion({
      stateHandle: "SH-secret",
      remediation: {
        value: [
          {
            name: "select-authenticator-authenticate",
            href: `${OKTA}/idp/idx/challenge`,
            value: [
              {
                name: "authenticator",
                options: factors.map((f) => ({
                  label: f.label,
                  value: {
                    form: {
                      value: [
                        { name: "id", value: f.id },
                        ...(f.methodType
                          ? [{ name: "methodType", value: f.methodType }]
                          : []),
                      ],
                    },
                  },
                })),
              },
            ],
          },
        ],
      },
    });
  const success = () =>
    ion({
      success: {
        name: "success-redirect",
        href: `${OKTA}/login/token/redirect?stateToken=ST2`,
      },
    });

  const mock = t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const method = init.method ?? "GET";
      const body = String(init.body ?? "");
      const headers = (init.headers ?? {}) as Record<string, string>;
      sent.push({ method, url: url.href, body, cookie: headers.Cookie ?? "" });
      const path = `${url.host}${url.pathname}`;
      const json = body ? JSON.parse(body) : {};

      if (path === "api.payroll.justworks.com/sso/login") {
        return new Response(null, {
          status: 307,
          headers: {
            location: `${OKTA}/oauth2/default/v1/authorize?client_id=x`,
          },
        });
      }
      if (path === "login.justworks.com/oauth2/default/v1/authorize") {
        if (s.botCheck) {
          return new Response("<html>Just a moment...</html>", {
            status: 403,
            headers: {
              "content-type": "text/html",
              "cf-mitigated": "challenge",
            },
          });
        }
        return new Response(
          `<script>var stateToken = 'ST\\x2Dsecret';</script>`,
          {
            headers: {
              "content-type": "text/html",
              "set-cookie": "JSESSIONID=okta1; Path=/; Secure",
            },
          },
        );
      }
      if (path === "login.justworks.com/idp/idx/introspect") {
        assert.equal(json.stateToken, "ST-secret");
        return ion({
          stateHandle: "SH-secret",
          remediation: {
            value: [{ name: "identify", href: `${OKTA}/idp/idx/identify` }],
          },
        });
      }
      if (path === "login.justworks.com/idp/idx/identify") {
        assert.equal(json.identifier, "jane");
        // Justworks' Okta takes the password with the username (as the live spike did).
        if (!s.passwordFirst && json.credentials?.passcode !== "hunter2") {
          return ion({
            stateHandle: "SH-secret",
            messages: { value: [{ message: "Expecting a password" }] },
          });
        }
        if (s.passwordFirst) return select([PASSWORD]);
        return s.factors?.length ? select(s.factors) : success();
      }
      if (path === "login.justworks.com/idp/idx/challenge") {
        current = [PASSWORD, GOOGLE, PHONE].find(
          (f) => f.id === json.authenticator.id,
        );
        return ion({
          stateHandle: "SH-secret",
          currentAuthenticatorEnrollment: {
            value: {
              type: current?.type,
              key: current?.type === "app" ? "google_otp" : undefined,
            },
          },
          remediation: {
            value: [
              {
                name: "challenge-authenticator",
                href: `${OKTA}/idp/idx/challenge/answer`,
              },
            ],
          },
        });
      }
      if (path === "login.justworks.com/idp/idx/challenge/answer") {
        const code = json.credentials.passcode;
        if (current?.type === "password") {
          if (code !== "hunter2")
            return ion({
              messages: { value: [{ message: "Password is incorrect" }] },
            });
          passwordDone = true;
          return s.factors?.length ? select(s.factors) : success();
        }
        const expected = totp(SECRET, NOW);
        if (code !== expected && code !== "123456") {
          return ion({
            stateHandle: "SH-secret",
            messages: { value: [{ message: "Invalid code. Try again." }] },
          });
        }
        return success();
      }
      if (path === "login.justworks.com/login/token/redirect") {
        return new Response(null, {
          status: 302,
          headers: {
            location: `${API}/data/authorization-code/callback?code=c&state=s`,
            "set-cookie": "idx=okta2; Path=/",
          },
        });
      }
      if (
        path === "api.payroll.justworks.com/data/authorization-code/callback"
      ) {
        const r = new Response("ok", {
          headers: { "content-type": "text/html" },
        });
        r.headers.append(
          "set-cookie",
          "jw_gsid_prod=SESSION; Path=/; Secure; HttpOnly",
        );
        r.headers.append("set-cookie", "_nm=n1; Path=/");
        return r;
      }
      if (path === "api.payroll.justworks.com/data/viewer") {
        const companies = Object.fromEntries(
          (s.companies ?? ["company_1"]).map((c) => [c, { company_id: c }]),
        );
        return new Response(JSON.stringify({ viewer: { companies } }), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("unexpected", { status: 599 });
    },
  );
  return { sent, mock, passwordDone: () => passwordDone };
}

function logs() {
  const lines: string[] = [];
  const write = (message: string, data?: unknown) => {
    lines.push(`${message} ${JSON.stringify(data ?? {})}`);
  };
  return { lines, logger: { info: write, warn: write, error: write } };
}

function login(
  opts: { totpSecret?: string; companyId?: string; now?: () => number } = {},
) {
  const log = logs();
  const l = new WebappLogin({
    apiBaseUrl: API,
    username: "jane",
    password: "hunter2",
    logger: log.logger,
    now: () => NOW,
    ...opts,
  });
  return { l, log };
}

test("login: authenticator app with a TOTP secret signs in unattended", async (t) => {
  fakeJustworks(t, { factors: [GOOGLE, PHONE] });
  const { l } = login({ totpSecret: SECRET });
  const result = await l.start();
  assert.equal(result.status, "signed-in");
  assert.ok(result.status === "signed-in");
  assert.equal(result.session.companyId, "company_1");
  assert.match(result.session.cookie, /(^|; )jw_gsid_prod=SESSION(;|$)/);
  assert.match(result.session.cookie, /(^|; )_nm=n1(;|$)/);
  assert.doesNotMatch(result.session.cookie, /JSESSIONID|idx=/); // Okta's cookies stay with Okta
});

test("login: an account Okta lets in without MFA signs in with no code", async (t) => {
  fakeJustworks(t, {});
  const { l } = login();
  const result = await l.start();
  assert.equal(result.status, "signed-in");
  assert.equal(l.pending(), false);
});

test("login: without a secret it waits for a code, then finishes with it", async (t) => {
  const { sent } = fakeJustworks(t, { factors: [GOOGLE, PHONE] });
  const { l } = login();
  assert.deepEqual(await l.start(), { status: "needs-code" });
  assert.equal(l.pending(), true);
  const result = await l.submitCode("123456");
  assert.equal(result.status, "signed-in");
  assert.equal(l.pending(), false);
  const answer = sent.find((r) => r.url.endsWith("/challenge/answer"));
  assert.deepEqual(JSON.parse(answer?.body ?? "{}").credentials, {
    passcode: "123456",
  });
});

test("login: a wrong code is reported and the sign-in stays open for another try", async (t) => {
  fakeJustworks(t, { factors: [GOOGLE] });
  const { l } = login();
  await l.start();
  await assert.rejects(
    l.submitCode("000000"),
    (e) => e instanceof LoginError && /Invalid code/.test(e.message),
  );
  assert.equal(l.pending(), true);
  assert.equal((await l.submitCode("123456")).status, "signed-in");
});

test("login: a code after 5 minutes asks to start again and calls nothing", async (t) => {
  const { sent } = fakeJustworks(t, { factors: [GOOGLE] });
  let now = NOW;
  const { l } = login({ now: () => now });
  await l.start();
  const before = sent.length;
  now += 5 * 60_000 + 1;
  assert.equal(l.pending(), false);
  await assert.rejects(l.submitCode("123456"), /start sign-in again/);
  assert.equal(sent.length, before);
});

test("login: a password challenge is answered with the password, then the code", async (t) => {
  const fake = fakeJustworks(t, { passwordFirst: true, factors: [GOOGLE] });
  const { l } = login({ totpSecret: SECRET });
  assert.equal((await l.start()).status, "signed-in");
  assert.equal(fake.passwordDone(), true);
});

test("login: only phone offered is an unsupported factor", async (t) => {
  fakeJustworks(t, { factors: [PHONE] });
  const { l } = login({ totpSecret: SECRET });
  await assert.rejects(
    l.start(),
    (e) => e instanceof LoginError && /unsupported MFA factor/.test(e.message),
  );
});

test("login: a Cloudflare challenge on the sign-in page is a bot-check error", async (t) => {
  fakeJustworks(t, { botCheck: true });
  const { l } = login({ totpSecret: SECRET });
  await assert.rejects(
    l.start(),
    (e) => e instanceof LoginError && /bot check/.test(e.message),
  );
});

test("login: several companies need the configured company ID", async (t) => {
  fakeJustworks(t, {
    factors: [GOOGLE],
    companies: ["company_1", "company_2"],
  });
  await assert.rejects(
    login({ totpSecret: SECRET }).l.start(),
    /JW_WEB_COMPANY_ID/,
  );
  const { l } = login({ totpSecret: SECRET, companyId: "company_2" });
  const result = await l.start();
  assert.ok(result.status === "signed-in");
  assert.equal(result.session.companyId, "company_2");
});

test("login: no password, code, cookie, stateHandle or stateToken reaches the logs", async (t) => {
  fakeJustworks(t, { passwordFirst: true, factors: [GOOGLE] });
  const { l, log } = login();
  await l.start();
  await l.submitCode("123456");
  assert.ok(log.lines.length > 0);
  for (const secret of [
    "hunter2",
    "123456",
    "SESSION",
    "n1",
    "okta1",
    "okta2",
    "SH-secret",
    "ST-secret",
    "ST2",
  ]) {
    assert.ok(
      !log.lines.some((line) => line.includes(secret)),
      `${secret} was logged`,
    );
  }
});

test("login: a challenge Okta asks again is not answered again", async (t) => {
  // Okta re-presents the code challenge (e.g. reporting the rejection only on the field).
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const ion = (body: unknown) =>
      new Response(JSON.stringify(body), {
        headers: { "content-type": "application/ion+json" },
      });
    if (url.pathname === "/sso/login") {
      return new Response(null, {
        status: 307,
        headers: { location: `${OKTA}/oauth2/default/v1/authorize` },
      });
    }
    if (url.pathname === "/oauth2/default/v1/authorize") {
      return new Response("var stateToken = 'ST';", {
        headers: { "content-type": "text/html" },
      });
    }
    if (url.pathname === "/idp/idx/introspect") {
      return ion({
        stateHandle: "SH",
        remediation: {
          value: [{ name: "identify", href: `${OKTA}/idp/idx/identify` }],
        },
      });
    }
    return ion({
      stateHandle: "SH",
      currentAuthenticatorEnrollment: { value: { type: "app" } },
      remediation: {
        value: [
          {
            name: "challenge-authenticator",
            href: `${OKTA}/idp/idx/challenge/answer`,
          },
        ],
      },
    });
  });
  const answers = () =>
    (
      globalThis.fetch as unknown as {
        mock: { calls: { arguments: unknown[] }[] };
      }
    ).mock.calls.filter((c) =>
      String(c.arguments[0]).endsWith("/challenge/answer"),
    ).length;
  const { l } = login({ totpSecret: SECRET });
  await assert.rejects(
    l.start(),
    (e) => e instanceof LoginError && /rejected/.test(e.message),
  );
  assert.equal(answers(), 1);
});
