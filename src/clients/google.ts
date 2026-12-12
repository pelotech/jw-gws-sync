/** Google Workspace Admin Directory API client: service-account JWT auth, retries, pagination */

import { createSign } from "node:crypto";
import sharp from "sharp";
import type { Config } from "../config.ts";
import type { Logger } from "../logger.ts";
import type {
  CreateUserPayload,
  GoogleGroup,
  GoogleGroupMember,
  GoogleUser,
  UpdateUserPayload,
} from "../types/google.ts";
import { fetchWithRetry, HttpError, httpError } from "./http.ts";

const TOKEN_EXPIRY_BUFFER_MS = 5 * 60 * 1000;
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ADMIN_BASE = "https://admin.googleapis.com/admin/directory/v1";
const SCOPES = [
  "https://www.googleapis.com/auth/admin.directory.user",
  "https://www.googleapis.com/auth/admin.directory.group",
  "https://www.googleapis.com/auth/admin.directory.group.member",
].join(" ");
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";
// Its own token, so a deployment without this scope loses only the start date.
const SCHEMA_SCOPE =
  "https://www.googleapis.com/auth/admin.directory.userschema";
const SCHEMA = "Justworks";
// Sign-out and revoking app access when someone leaves.
const SECURITY_SCOPE =
  "https://www.googleapis.com/auth/admin.directory.user.security";

export interface UserSchemaField {
  fieldName: string;
  displayName: string;
  fieldType: "DATE" | "STRING";
  /** Who can see it: admins and the person, or everyone in the domain. */
  readAccessType: "ADMINS_AND_SELF" | "ALL_DOMAIN_USERS";
}
/** Downloads above this are refused before decoding. */
const PHOTO_MAX_BYTES = 20 * 1024 * 1024;
/** Google shows profile photos small; a 512px JPEG stays well under its upload limit. */
const PHOTO_SIZE = 512;
const GMAIL_SEND =
  "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";

const enc = encodeURIComponent;

/** Resolve to null instead of throwing when the API answers 404. */
async function unless404<T>(request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  }
}

export class GoogleWorkspaceClient {
  /** Access tokens by "user scope": the admin for the Directory, a sender for Gmail. */
  private tokens = new Map<
    string,
    { accessToken: string; expiresAt: number }
  >();
  private config: Config;
  private logger: Logger;

  constructor(config: Config, logger: Logger) {
    this.config = config;
    this.logger = logger;
  }

  /** Access token acting as `sub`, via a signed service-account JWT; cached until near expiry. */
  private async ensureToken(
    sub = this.config.googleAdminEmail[0],
    scope = SCOPES,
  ): Promise<string> {
    const cached = this.tokens.get(`${sub} ${scope}`);
    if (cached && Date.now() < cached.expiresAt - TOKEN_EXPIRY_BUFFER_MS) {
      return cached.accessToken;
    }

    const sa = JSON.parse(this.config.googleServiceAccountJson) as {
      client_email: string;
      private_key: string;
    };
    const now = Math.floor(Date.now() / 1000);
    const b64 = (o: object) =>
      Buffer.from(JSON.stringify(o)).toString("base64url");
    const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
      iss: sa.client_email,
      sub,
      scope,
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600,
    })}`;
    const signature = createSign("RSA-SHA256")
      .update(unsigned)
      .sign(sa.private_key, "base64url");

    const response = await fetch(TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${unsigned}.${signature}`,
      }),
    });
    if (!response.ok) throw await httpError("Google token exchange", response);

    const data = (await response.json()) as {
      access_token: string;
      expires_in: number;
    };
    this.tokens.set(`${sub} ${scope}`, {
      accessToken: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    });
    this.logger.info("Google access token obtained", {
      expiresIn: data.expires_in,
    });
    return data.access_token;
  }

  /** Authenticated JSON request. Throws HttpError on any non-2xx, 404 included. */
  private async request<T>(
    path: string,
    init: RequestInit = {},
    scope = SCOPES,
  ): Promise<T> {
    // Last line of defence: the sync logs instead of writing in a dry run, and
    // a code path that forgets to check still can't change Google.
    if (this.config.dryRun && (init.method ?? "GET") !== "GET") {
      throw new Error(
        `DRY_RUN is on: refused ${init.method} ${path.split("?")[0]}`,
      );
    }
    const token = await this.ensureToken(undefined, scope);
    const response = await fetchWithRetry(
      `${ADMIN_BASE}${path}`,
      {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
      },
      this.logger,
      "Google API",
    );
    if (!response.ok) throw await httpError("Google API", response);
    const text = await response.text(); // DELETE answers with an empty body
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Send a plain-text email as `from`, a Workspace user, through Gmail. */
  async sendMail(
    from: string,
    to: string,
    subject: string,
    text: string,
    /** For alerts about the service itself, which a dry run still needs. */
    allowInDryRun = false,
  ): Promise<void> {
    if (this.config.dryRun && !allowInDryRun)
      throw new Error("DRY_RUN is on: refused to send email");
    // A line break in an address would let it add headers (e.g. a Bcc).
    if (/[\r\n]/.test(from + to)) throw new Error("Invalid email address");
    const b64 = (s: string) => Buffer.from(s).toString("base64");
    const message = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: =?UTF-8?B?${b64(subject)}?=`,
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      b64(text),
    ].join("\r\n");
    const token = await this.ensureToken(from, GMAIL_SCOPE);
    // fetchWithRetry doesn't retry a POST on 5xx, so a send isn't doubled.
    const response = await fetchWithRetry(
      GMAIL_SEND,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          raw: Buffer.from(message).toString("base64url"),
        }),
      },
      this.logger,
      "Gmail",
    );
    if (!response.ok) throw await httpError("Gmail", response);
    await response.body?.cancel();
  }

  /** Every page of a list endpoint; `key` names the items array in each page. */
  private async listAll<T>(
    path: string,
    key: "users" | "groups" | "members",
    params: Record<string, string> = {},
  ): Promise<T[]> {
    const items: T[] = [];
    let pageToken: string | undefined;
    do {
      const query = new URLSearchParams(params);
      if (pageToken) query.set("pageToken", pageToken);
      const page = await this.request<
        Partial<Record<typeof key, T[]>> & { nextPageToken?: string }
      >(`${path}?${query}`);
      items.push(...(page[key] ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    this.logger.info(`Fetched Google ${key}`, { path, count: items.length });
    return items;
  }

  listUsers(): Promise<GoogleUser[]> {
    return this.listAll("/users", "users", {
      customer: this.config.googleCustomerId,
      maxResults: "500",
      projection: "full", // includes custom schemas
    });
  }

  /** null if no such user. */
  getUser(email: string): Promise<GoogleUser | null> {
    return unless404(this.request<GoogleUser>(`/users/${enc(email)}`));
  }

  async createUser(payload: CreateUserPayload): Promise<void> {
    await this.request("/users", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  async updateUser(email: string, payload: UpdateUserPayload): Promise<void> {
    await this.request(`/users/${enc(email)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  }

  /** The fields of Google's Justworks custom field set, or null without one. */
  async userSchemaFields(): Promise<
    Pick<UserSchemaField, "fieldName" | "readAccessType">[] | null
  > {
    const schema = await unless404(
      this.request<{ fields?: UserSchemaField[] }>(
        this.schemaPath(SCHEMA),
        {},
        SCHEMA_SCOPE,
      ),
    );
    return (
      schema &&
      (schema.fields ?? []).map(({ fieldName, readAccessType }) => ({
        fieldName,
        readAccessType,
      }))
    );
  }

  /**
   * Add or change fields of the Justworks field set, creating it if needed.
   * Fields not listed are kept as Google has them.
   */
  async saveUserSchemaFields(fields: UserSchemaField[]): Promise<void> {
    const schema = await unless404(
      this.request<{ fields?: UserSchemaField[] }>(
        this.schemaPath(SCHEMA),
        {},
        SCHEMA_SCOPE,
      ),
    );
    if (!schema) {
      await this.request(
        this.schemaPath(),
        {
          method: "POST",
          body: JSON.stringify({
            schemaName: SCHEMA,
            displayName: "Justworks",
            fields,
          }),
        },
        SCHEMA_SCOPE,
      );
      return;
    }
    const names = new Set(fields.map((f) => f.fieldName));
    await this.request(
      this.schemaPath(SCHEMA),
      {
        method: "PUT",
        body: JSON.stringify({
          ...schema,
          fields: [
            ...(schema.fields ?? []).filter((f) => !names.has(f.fieldName)),
            ...fields,
          ],
        }),
      },
      SCHEMA_SCOPE,
    );
  }

  private schemaPath(name?: string): string {
    const base = `/customer/${enc(this.config.googleCustomerId)}/schemas`;
    return name ? `${base}/${name}` : base;
  }

  /**
   * Download an image (https), convert it to a square-cropped 512px JPEG and
   * make it the user's photo. The bytes decide the format, not the label
   * (S3 often says binary/octet-stream); anything unreadable uploads nothing.
   */
  async copyPhoto(email: string, url: string): Promise<void> {
    if (!url.startsWith("https://")) throw new Error("Photo link isn't https");
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Photo download failed (${response.status})`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > PHOTO_MAX_BYTES) throw new Error("Photo is over 20 MB");
    let jpeg: Buffer;
    try {
      jpeg = await sharp(bytes, { limitInputPixels: 50_000_000 })
        .rotate() // follow the camera's orientation
        .resize(PHOTO_SIZE, PHOTO_SIZE, {
          fit: "cover",
          withoutEnlargement: true,
        })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 85 })
        .toBuffer();
    } catch (err) {
      throw new Error(
        `Photo couldn't be read as an image (${err instanceof Error ? err.message : String(err)})`,
      );
    }
    await this.request(`/users/${enc(email)}/photos/thumbnail`, {
      method: "PUT",
      body: JSON.stringify({
        photoData: jpeg.toString("base64url"),
        mimeType: "image/jpeg",
      }),
    });
  }

  /**
   * Suspend and hide from the directory first, so a later failure still leaves
   * them locked out; then sign out everywhere and revoke app tokens and app
   * passwords.
   */
  async suspendUser(email: string): Promise<void> {
    await this.updateUser(email, {
      suspended: true,
      includeInGlobalAddressList: false,
    });
    const user = `/users/${enc(email)}`;
    const secure = <T>(path: string, method = "GET") =>
      this.request<T>(`${user}${path}`, { method }, SECURITY_SCOPE);
    await secure("/signOut", "POST");
    const tokens = await secure<{ items?: { clientId: string }[] }>("/tokens");
    for (const { clientId } of tokens?.items ?? []) {
      await secure(`/tokens/${enc(clientId)}`, "DELETE");
    }
    const asps = await secure<{ items?: { codeId: number }[] }>("/asps");
    for (const { codeId } of asps?.items ?? []) {
      await secure(`/asps/${codeId}`, "DELETE");
    }
  }

  listGroups(): Promise<GoogleGroup[]> {
    return this.listAll("/groups", "groups", {
      customer: this.config.googleCustomerId,
      maxResults: "200",
    });
  }

  async createGroup(group: {
    email: string;
    name: string;
    description: string;
  }): Promise<void> {
    await this.request("/groups", {
      method: "POST",
      body: JSON.stringify(group),
    });
  }

  /** Throws (404) if the group doesn't exist, so a misnamed protected group fails loudly. */
  listGroupMembers(groupKey: string): Promise<GoogleGroupMember[]> {
    return this.listAll(`/groups/${enc(groupKey)}/members`, "members");
  }

  async addGroupMember(groupKey: string, email: string): Promise<void> {
    await this.request(`/groups/${enc(groupKey)}/members`, {
      method: "POST",
      body: JSON.stringify({ email, role: "MEMBER" }),
    });
  }

  /** Already gone (404) counts as removed. */
  async removeGroupMember(groupKey: string, email: string): Promise<void> {
    await unless404(
      this.request(`/groups/${enc(groupKey)}/members/${enc(email)}`, {
        method: "DELETE",
      }),
    );
  }
}
