/** Google Directory client: auth, 404 handling, retries and pagination against a stubbed fetch. */

import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { type TestContext, test } from "node:test";
import sharp from "sharp";
import { GoogleWorkspaceClient } from "../src/clients/google.ts";
import { HttpError, retryPolicy } from "../src/clients/http.ts";
import type { Config } from "../src/config.ts";

retryPolicy.baseDelayMs = 0;

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const config = {
  googleServiceAccountJson: JSON.stringify({
    client_email: "sync@project.iam.gserviceaccount.com",
    private_key: privateKey,
  }),
  googleAdminEmail: ["admin@example.com", "backup@example.com"],
  googleCustomerId: "C0abc",
} as Config;

const silent = { info() {}, warn() {}, error() {} };
const TOKEN_URL = "https://oauth2.googleapis.com/token";

interface Call {
  path: string;
  method: string;
  body: string;
}

const json = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers });

/** Stub fetch: the token endpoint always succeeds; API calls go to `api`. */
function stubGoogle(
  t: TestContext,
  api: (call: Call, n: number) => Response,
): { calls: Call[]; tokenBodies: URLSearchParams[] } {
  const calls: Call[] = [];
  const tokenBodies: URLSearchParams[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      if (url.href === TOKEN_URL) {
        tokenBodies.push(new URLSearchParams(String(init.body)));
        return json({ access_token: "tok", expires_in: 3600 });
      }
      const call = {
        path: url.pathname.replace("/admin/directory/v1", "") + url.search,
        method: init.method ?? "GET",
        body: String(init.body ?? ""),
      };
      calls.push(call);
      return api(call, calls.length);
    },
  );
  return { calls, tokenBodies };
}

const client = () => new GoogleWorkspaceClient(config, silent);

test("getUser: 404 resolves to null", async (t) => {
  stubGoogle(t, () => json({ error: "not found" }, 404));
  assert.equal(await client().getUser("nobody@example.com"), null);
});

test("listGroupMembers: a missing group throws a 404 HttpError", async (t) => {
  stubGoogle(t, () => json({ error: "not found" }, 404));
  await assert.rejects(
    client().listGroupMembers("protected@example.com"),
    (e) => e instanceof HttpError && e.status === 404,
  );
});

test("removeGroupMember: an already-removed member (404) is not an error", async (t) => {
  const { calls } = stubGoogle(t, () => json({}, 404));
  await client().removeGroupMember("eng@example.com", "a@example.com");
  assert.deepEqual(calls[0], {
    path: "/groups/eng%40example.com/members/a%40example.com",
    method: "DELETE",
    body: "",
  });
});

test("listUsers: follows nextPageToken across pages", async (t) => {
  const { calls } = stubGoogle(t, (_call, n) =>
    n === 1
      ? json({ users: [{ primaryEmail: "a@x" }], nextPageToken: "p2" })
      : json({ users: [{ primaryEmail: "b@x" }] }),
  );
  const users = await client().listUsers();
  assert.deepEqual(
    users.map((u) => u.primaryEmail),
    ["a@x", "b@x"],
  );
  assert.equal(
    calls[0].path,
    "/users?customer=C0abc&maxResults=500&projection=full",
  );
  assert.equal(
    calls[1].path,
    "/users?customer=C0abc&maxResults=500&projection=full&pageToken=p2",
  );
});

test("listGroupMembers: an empty group (no members key) is an empty list", async (t) => {
  stubGoogle(t, () => json({ kind: "admin#directory#members" }));
  assert.deepEqual(await client().listGroupMembers("eng@example.com"), []);
});

test("429 honours Retry-After, then succeeds", async (t) => {
  const { calls } = stubGoogle(t, (_c, n) =>
    n === 1
      ? json({}, 429, { "Retry-After": "0" })
      : json({ primaryEmail: "a@x" }),
  );
  assert.equal((await client().getUser("a@x"))?.primaryEmail, "a@x");
  assert.equal(calls.length, 2);
});

test("GET retries 5xx and gives up after 3 retries", async (t) => {
  const { calls } = stubGoogle(t, () => json({}, 503));
  await assert.rejects(
    client().listUsers(),
    (e) => e instanceof HttpError && e.status === 503,
  );
  assert.equal(calls.length, 4);
});

test("POST is not retried on 5xx (the create may have happened)", async (t) => {
  const { calls } = stubGoogle(t, () => json({}, 500));
  await assert.rejects(
    client().addGroupMember("eng@example.com", "a@example.com"),
    (e) => e instanceof HttpError && e.status === 500,
  );
  assert.equal(calls.length, 1);
});

test("POST is retried on 429", async (t) => {
  const { calls } = stubGoogle(t, (_c, n) =>
    n === 1 ? json({}, 429, { "Retry-After": "0" }) : json({}),
  );
  await client().addGroupMember("eng@example.com", "a@example.com");
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[1].body), {
    email: "a@example.com",
    role: "MEMBER",
  });
});

test("suspendUser: suspends and hides from the directory, then signs out and revokes app access", async (t) => {
  const { calls, tokenBodies } = stubGoogle(t, (call) => {
    if (call.path.endsWith("/tokens"))
      return json({ items: [{ clientId: "app 1" }, { clientId: "app2" }] });
    if (call.path.endsWith("/asps")) return json({ items: [{ codeId: 7 }] });
    return json({});
  });
  await client().suspendUser("a+b@example.com");
  const u = "/users/a%2Bb%40example.com";
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path} ${c.body ?? ""}`.trim()),
    [
      `PATCH ${u} {"suspended":true,"includeInGlobalAddressList":false}`,
      `POST ${u}/signOut`,
      `GET ${u}/tokens`,
      `DELETE ${u}/tokens/app%201`,
      `DELETE ${u}/tokens/app2`,
      `GET ${u}/asps`,
      `DELETE ${u}/asps/7`,
    ],
  );
  // Sign-out and revoking use their own token, with the user.security scope.
  const scopes = tokenBodies.map(
    (b) =>
      JSON.parse(
        Buffer.from(
          String(b.get("assertion")).split(".")[1],
          "base64url",
        ).toString(),
      ).scope,
  );
  assert.deepEqual(
    scopes.at(-1),
    "https://www.googleapis.com/auth/admin.directory.user.security",
  );
});

test("suspendUser: no app tokens or app passwords is fine", async (t) => {
  const { calls } = stubGoogle(t, () => json({}));
  await client().suspendUser("a@example.com");
  assert.equal(calls.filter((c) => c.method === "DELETE").length, 0);
});

test("token: one signed JWT exchange is reused across calls", async (t) => {
  const { tokenBodies } = stubGoogle(t, () => json({ users: [] }));
  const gws = client();
  await gws.listUsers();
  await gws.listUsers();
  assert.equal(tokenBodies.length, 1);

  const assertion = tokenBodies[0].get("assertion") ?? "";
  const [header, payload, signature] = assertion.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
  assert.equal(claims.iss, "sync@project.iam.gserviceaccount.com");
  assert.equal(claims.sub, "admin@example.com");
  assert.equal(claims.aud, TOKEN_URL);
  assert.match(claims.scope, /admin\.directory\.user/);
  assert.equal(claims.exp - claims.iat, 3600);
  assert.ok(
    createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, signature, "base64url"),
  );
});

test("dry run: every write is refused before it reaches Google; reads still work", async (t) => {
  const { calls } = stubGoogle(t, () => json({ users: [] }));
  const gws = new GoogleWorkspaceClient({ ...config, dryRun: true }, silent);
  const writes: Array<[string, () => Promise<unknown>]> = [
    ["createUser", () => gws.createUser({} as never)],
    ["updateUser", () => gws.updateUser("a@example.com", {})],
    ["suspendUser", () => gws.suspendUser("a@example.com")],
    ["createGroup", () => gws.createGroup({} as never)],
    [
      "addGroupMember",
      () => gws.addGroupMember("g@example.com", "a@example.com"),
    ],
    [
      "removeGroupMember",
      () => gws.removeGroupMember("g@example.com", "a@example.com"),
    ],
    [
      "sendMail",
      () => gws.sendMail("hr@example.com", "a@home.example", "Hi", "Hi"),
    ],
  ];
  for (const [name, write] of writes) {
    await assert.rejects(write, /DRY_RUN/, name);
  }
  assert.equal(calls.length, 0);

  await gws.listUsers();
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET"],
  );
});

test("sendMail: sends as the sender through Gmail, with a token for that user", async (t) => {
  const { calls, tokenBodies } = stubGoogle(t, () => json({ id: "m1" }));
  await client().sendMail(
    "hr@example.com",
    "ann@home.example",
    "Welcome, Zoë",
    "Hi Zoë\nLine two",
  );
  assert.equal(calls[0].path, "/gmail/v1/users/me/messages/send");
  assert.equal(calls[0].method, "POST");
  const raw = Buffer.from(
    JSON.parse(calls[0].body).raw,
    "base64url",
  ).toString();
  const [head, body] = raw.split("\r\n\r\n");
  assert.match(head, /^From: hr@example\.com\r\nTo: ann@home\.example\r\n/);
  assert.match(head, /Subject: =\?UTF-8\?B\?/);
  assert.equal(Buffer.from(body, "base64").toString(), "Hi Zoë\nLine two");

  const claims = JSON.parse(
    Buffer.from(
      (tokenBodies[0].get("assertion") ?? "").split(".")[1],
      "base64url",
    ).toString(),
  );
  assert.equal(claims.sub, "hr@example.com");
  assert.equal(claims.scope, "https://www.googleapis.com/auth/gmail.send");
});

test("sendMail: an address with a line break is refused (no header injection)", async (t) => {
  const { calls } = stubGoogle(t, () => json({ id: "m1" }));
  await assert.rejects(
    client().sendMail(
      "hr@example.com",
      "a@x.example\r\nBcc: b@x.example",
      "S",
      "T",
    ),
  );
  assert.equal(calls.length, 0);
});

test("sendMail: an alert may be sent in a dry run when asked", async (t) => {
  const { calls } = stubGoogle(t, () => json({ id: "m1" }));
  const gws = new GoogleWorkspaceClient({ ...config, dryRun: true }, silent);
  await gws.sendMail("hr@example.com", "hr@example.com", "Alert", "x", true);
  assert.equal(calls[0].path, "/gmail/v1/users/me/messages/send");
});

test("copyPhoto: converts any readable image to a small JPEG before uploading", async (t) => {
  // S3 often labels photos binary/octet-stream; the bytes decide.
  const webp = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: "#c33" },
  })
    .webp()
    .toBuffer();
  const { calls } = stubGoogle(t, (call) =>
    call.path === "/a.jpg"
      ? new Response(webp, {
          headers: { "content-type": "binary/octet-stream" },
        })
      : json({}),
  );
  await client().copyPhoto("ann@example.com", "https://s3.amazonaws.com/a.jpg");
  assert.equal(calls[1].path, "/users/ann%40example.com/photos/thumbnail");
  assert.equal(calls[1].method, "PUT");
  const body = JSON.parse(calls[1].body);
  assert.equal(body.mimeType, "image/jpeg");
  const meta = await sharp(Buffer.from(body.photoData, "base64url")).metadata();
  assert.equal(meta.format, "jpeg");
  assert.equal(Math.max(meta.width ?? 0, meta.height ?? 0), 512);
});

test("copyPhoto: something that isn't an image, or a link that isn't https, uploads nothing", async (t) => {
  const { calls } = stubGoogle(
    t,
    () => new Response("<html>", { headers: { "content-type": "image/jpeg" } }),
  );
  await assert.rejects(
    client().copyPhoto("ann@example.com", "https://s3.amazonaws.com/a.jpg"),
    /couldn't be read as an image/,
  );
  await assert.rejects(
    client().copyPhoto("ann@example.com", "http://s3.amazonaws.com/a.jpg"),
    /https/,
  );
  assert.equal(calls.length, 1); // the download only
});

test("user schema: created with the userschema scope only, then fields added or changed", async (t) => {
  let schema: Record<string, unknown> | null = null;
  const { calls, tokenBodies } = stubGoogle(t, (call) => {
    if (call.method === "GET") return schema ? json(schema) : json({}, 404);
    schema = JSON.parse(call.body);
    return json(schema);
  });
  const field = (fieldName: string, readAccessType: string) => ({
    fieldName,
    displayName: fieldName,
    fieldType: "STRING" as const,
    readAccessType: readAccessType as "ADMINS_AND_SELF" | "ALL_DOMAIN_USERS",
  });
  assert.equal(await client().userSchemaFields(), null);
  await client().saveUserSchemaFields([field("startDate", "ADMINS_AND_SELF")]);
  assert.equal(calls[2].method, "POST");
  assert.match(calls[2].path, /^\/customer\/.+\/schemas$/);
  assert.deepEqual(await client().userSchemaFields(), [
    { fieldName: "startDate", readAccessType: "ADMINS_AND_SELF" },
  ]);

  // Existing fields keep their settings (and Google's ids); a listed one is replaced.
  (
    schema as unknown as { fields: Record<string, unknown>[] }
  ).fields[0].fieldId = "f1";
  await client().saveUserSchemaFields([
    field("githubUsername", "ALL_DOMAIN_USERS"),
  ]);
  await client().saveUserSchemaFields([
    field("githubUsername", "ADMINS_AND_SELF"),
  ]);
  const put = calls.filter((c) => c.method === "PUT").at(-1);
  assert.match(put?.path ?? "", /\/schemas\/Justworks$/);
  assert.deepEqual(JSON.parse(put?.body ?? "{}").fields, [
    { ...field("startDate", "ADMINS_AND_SELF"), fieldId: "f1" },
    field("githubUsername", "ADMINS_AND_SELF"),
  ]);
  const jwt = (body: URLSearchParams) =>
    JSON.parse(
      Buffer.from(
        String(body.get("assertion")).split(".")[1],
        "base64url",
      ).toString(),
    );
  assert.equal(
    jwt(tokenBodies[0]).scope,
    "https://www.googleapis.com/auth/admin.directory.userschema",
  );
});
