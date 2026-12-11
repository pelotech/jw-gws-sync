/**
 * Justworks webapp-mode read client.
 *
 * Calls the same internal API (`api.payroll.justworks.com/data/*`) that the
 * justworks.com webapp uses, authenticated with a session cookie + CSRF token
 * captured from an admin's browser. This is a bridge until Partner API
 * credentials are issued; once they are, switch `JW_CLIENT_MODE=partner`.
 *
 * Implements `JustworksReadClient` so the sync orchestrator is agnostic to
 * which implementation it's talking to.
 */

import type { JustworksMember } from "../types/justworks.ts";
import type { JustworksReadClient } from "./types.ts";

const MAX_RETRIES = 3;
const DEFAULT_INITIAL_BACKOFF_MS = 1000;

export type Logger = {
  info: (msg: string, data?: Record<string, unknown>) => void;
  warn: (msg: string, data?: Record<string, unknown>) => void;
  error: (msg: string, data?: Record<string, unknown>) => void;
};

export interface WebappSessionValues {
  cookie: string;
  csrfToken: string;
  companyId: string;
}

/**
 * Resolves the current session on each request. Returning `null` means no
 * session is available (not yet bootstrapped or cleared via the admin UI);
 * the client treats that as expired.
 */
export type WebappSessionProvider = () => Promise<WebappSessionValues | null>;

export interface JustworksWebappClientOptions {
  baseUrl: string;
  sessionProvider: WebappSessionProvider;
  logger: Logger;
  /** Injectable for testing. Defaults to global fetch. */
  fetcher?: typeof fetch;
  /** Initial backoff for 5xx retries. Overridable for tests. */
  initialBackoffMs?: number;
}

/** Thrown when the session cookie/CSRF token is no longer valid (401/403). */
export class JustworksSessionExpiredError extends Error {
  constructor(message = "Justworks session expired — refresh cookie + CSRF") {
    super(message);
    this.name = "JustworksSessionExpiredError";
  }
}

/** Thrown when the webapp returns HTML (bot-check / CAPTCHA) instead of JSON. */
export class JustworksBotCheckError extends Error {
  constructor(
    message = "Justworks bot-check encountered; refresh cf_clearance",
  ) {
    super(message);
    this.name = "JustworksBotCheckError";
  }
}

export class JustworksWebappClient implements JustworksReadClient {
  private readonly baseUrl: string;
  private readonly sessionProvider: WebappSessionProvider;
  private readonly logger: Logger;
  private readonly fetcher: typeof fetch;
  private readonly initialBackoffMs: number;

  constructor(opts: JustworksWebappClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, "");
    this.sessionProvider = opts.sessionProvider;
    this.logger = opts.logger;
    this.fetcher = opts.fetcher ?? fetch;
    this.initialBackoffMs = opts.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
  }

  async listActiveMembers(): Promise<JustworksMember[]> {
    // The webapp directory endpoint returns a slim list. We fetch the full
    // admin-details per member so the mapper can produce a complete record.
    const listBody = await this.apiRequest<{
      members: Array<{ member_id: string; member_status?: string }>;
    }>("/data/manage-people");

    const activeIds = listBody.members
      .filter((m) => m.member_status === "active")
      .map((m) => m.member_id);

    this.logger.info("Fetched webapp member directory", {
      total: listBody.members.length,
      active: activeIds.length,
    });

    const members: JustworksMember[] = [];
    for (const id of activeIds) {
      members.push(await this.getMember(id));
    }
    return members;
  }

  async getMember(id: string): Promise<JustworksMember> {
    const raw = await this.apiRequest<Record<string, unknown>>(
      `/data/members/${id}/admin-details`,
    );
    return this.toJustworksMember(raw);
  }

  /** Fetch wrapper: auth headers, retry on 429/5xx, surface session/bot errors. */
  private async apiRequest<T>(path: string): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const session = await this.sessionProvider();
    if (session === null) {
      throw new JustworksSessionExpiredError(
        "No webapp session available — bootstrap via /webapp-session",
      );
    }

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const response = await this.fetcher(url, {
        headers: this.authHeaders(session),
      });

      if (response.status === 401 || response.status === 403) {
        await response.text();
        throw new JustworksSessionExpiredError(
          `Justworks ${response.status} on ${path} — refresh cookie + CSRF`,
        );
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (response.ok && contentType.includes("text/html")) {
        await response.text();
        throw new JustworksBotCheckError(
          `Justworks returned HTML on ${path} — likely Cloudflare bot-check`,
        );
      }

      if (response.ok) {
        return (await response.json()) as T;
      }

      const isRetryable = response.status === 429 || response.status >= 500;
      if (!isRetryable || attempt === MAX_RETRIES) {
        const text = await response.text();
        throw new Error(
          `Justworks webapp error: ${response.status} ${response.statusText} — ${text}`,
        );
      }

      let delayMs = this.initialBackoffMs * 2 ** attempt;
      if (response.status === 429) {
        const retryAfter = response.headers.get("Retry-After");
        if (retryAfter !== null) {
          const retryAfterMs = parseInt(retryAfter, 10) * 1000;
          if (!Number.isNaN(retryAfterMs) && retryAfterMs >= 0) {
            delayMs = retryAfterMs;
          }
        }
      }

      this.logger.warn("Retrying Justworks webapp request", {
        path,
        status: response.status,
        attempt: attempt + 1,
        delayMs,
      });

      await response.text();
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    throw new Error("Exhausted retries");
  }

  private authHeaders(session: WebappSessionValues): Record<string, string> {
    return {
      Cookie: session.cookie,
      "X-CSRF-Token": session.csrfToken,
      "X-Active-Company-Id": session.companyId,
      Accept: "application/json",
    };
  }

  /** Map a webapp admin-details payload into the canonical JustworksMember shape. */
  private toJustworksMember(raw: Record<string, unknown>): JustworksMember {
    const emails: JustworksMember["emails"] = [];
    if (typeof raw.email_work === "string" && raw.email_work) {
      emails.push({ type: "WORK", address: raw.email_work });
    }
    if (typeof raw.user_email === "string" && raw.user_email) {
      emails.push({ type: "PERSONAL", address: raw.user_email });
    }

    const phones: JustworksMember["phones"] = [];
    if (typeof raw.phone_office === "string" && raw.phone_office) {
      phones.push({ type: "WORK", number: raw.phone_office });
    }
    if (typeof raw.phone_cell === "string" && raw.phone_cell) {
      phones.push({ type: "MOBILE", number: raw.phone_cell });
    }
    if (typeof raw.phone_home === "string" && raw.phone_home) {
      phones.push({ type: "PERSONAL", number: raw.phone_home });
    }

    const department =
      typeof raw.department_id === "string" &&
      typeof raw.department_name === "string"
        ? { id: raw.department_id, name: raw.department_name }
        : undefined;

    const manager =
      typeof raw.manager_member_id === "string" && raw.manager_member_id
        ? { id: raw.manager_member_id }
        : undefined;

    const office =
      raw.office &&
      typeof raw.office === "object" &&
      typeof (raw.office as { name?: unknown }).name === "string"
        ? (raw.office as { name: string }).name
        : undefined;

    const status = raw.termination_status
      ? "TERMINATED"
      : raw.member_status === "active"
        ? "ACTIVE"
        : "ON_LEAVE";

    return {
      id: String(raw.member_id ?? ""),
      given_name: String(raw.first_name ?? ""),
      family_name: String(raw.last_name ?? ""),
      preferred_name:
        typeof raw.preferred_name === "string" && raw.preferred_name
          ? raw.preferred_name
          : undefined,
      emails,
      phones,
      job_title:
        typeof raw.desk_title === "string" ? raw.desk_title : undefined,
      department,
      manager,
      office,
      employment_start_date: String(raw.start_date ?? ""),
      employment_status: status,
    };
  }
}
