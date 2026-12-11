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

import type { Logger } from "../logger.ts";
import type { JustworksMember } from "../types/justworks.ts";
import { mergeCookies } from "../webapp/cookies.ts";
import { fetchWithRetry, httpError } from "./http.ts";
import type { JustworksReadClient } from "./types.ts";

export interface WebappSessionValues {
  cookie: string;
  /** Reads don't need it; sent only when set. */
  csrfToken?: string;
  companyId: string;
}

/** One group of the directory (employees, contractors, …), split by department. */
interface DirectoryGroup {
  departments?: { members?: { member_id: string }[] | null }[] | null;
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
  /** Persists the session cookie after Justworks rotates it (every response does). */
  saveCookie?: (cookie: string) => Promise<void>;
  /** Signs in again and stores the new session; false when that isn't possible. */
  reauthenticate?: () => Promise<boolean>;
  logger: Logger;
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
  private readonly saveCookie?: (cookie: string) => Promise<void>;
  private readonly reauthenticate?: () => Promise<boolean>;
  /** The sign-in in progress, shared by every request that needs it. */
  private signingIn?: Promise<boolean>;
  private readonly logger: Logger;

  constructor(opts: JustworksWebappClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, "");
    this.sessionProvider = opts.sessionProvider;
    this.saveCookie = opts.saveCookie;
    this.reauthenticate = opts.reauthenticate;
    this.logger = opts.logger;
  }

  async listCurrentMembers(): Promise<JustworksMember[]> {
    // The directory is a slim list grouped by kind; fetch admin-details per
    // member for a complete record. Only employees are synced: contractors
    // have no work email yet, and third-party admins aren't staff.
    const directory = await this.apiRequest<{ employees?: DirectoryGroup }>(
      (session) =>
        `/data/companies/${encodeURIComponent(session.companyId)}/manage-people`,
    );
    const currentIds = (directory.employees?.departments ?? []).flatMap((d) =>
      (d.members ?? []).map((m) => m.member_id),
    );

    this.logger.info("Fetched webapp member directory", {
      employees: currentIds.length,
    });

    const members: JustworksMember[] = [];
    for (const id of currentIds) {
      members.push(await this.getMember(id));
    }
    return members;
  }

  async getMember(id: string): Promise<JustworksMember> {
    const raw = await this.apiRequest<Record<string, unknown>>(
      `/data/members/${encodeURIComponent(id)}/admin-details`,
    );
    return this.toJustworksMember(raw);
  }

  /** GET with session headers; surfaces session-expired and bot-check responses as typed errors. */
  private async apiRequest<T>(
    route: string | ((session: WebappSessionValues) => string),
    retried = false,
  ): Promise<T> {
    const session = await this.sessionProvider();
    if (session === null) {
      if (!retried && (await this.signInAgain())) {
        return this.apiRequest(route, true);
      }
      throw new JustworksSessionExpiredError(
        "No webapp session available — bootstrap via /webapp-session",
      );
    }
    // Built from the session, which a sign-in may just have created.
    const path = typeof route === "string" ? route : route(session);
    const response = await fetchWithRetry(
      `${this.baseUrl}${path}`,
      { headers: this.authHeaders(session) },
      this.logger,
      "Justworks webapp",
    );
    const rotated = response.headers.getSetCookie();
    if (rotated.length > 0 && this.saveCookie) {
      await this.saveCookie(mergeCookies(session.cookie, rotated));
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      if (!retried && (await this.signInAgain())) {
        return this.apiRequest(route, true);
      }
      throw new JustworksSessionExpiredError(
        `Justworks ${response.status} on ${path} — refresh cookie + CSRF`,
      );
    }
    if (!response.ok) throw await httpError("Justworks webapp", response);
    if (response.headers.get("content-type")?.includes("text/html")) {
      await response.body?.cancel();
      throw new JustworksBotCheckError(
        `Justworks returned HTML on ${path} — likely Cloudflare bot-check`,
      );
    }
    return (await response.json()) as T;
  }

  private signInAgain(): Promise<boolean> {
    if (!this.reauthenticate) return Promise.resolve(false);
    this.signingIn ??= this.reauthenticate().finally(() => {
      this.signingIn = undefined;
    });
    return this.signingIn;
  }

  private authHeaders(session: WebappSessionValues): Record<string, string> {
    return {
      Cookie: session.cookie,
      ...(session.csrfToken ? { "X-CSRF-Token": session.csrfToken } : {}),
      "X-Active-Company-Id": session.companyId,
      Accept: "application/json",
      // The API answers the web app's own origin, as the browser sends it.
      Origin: "https://payroll.justworks.com",
      Referer: "https://payroll.justworks.com/",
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
