/**
 * Justworks webapp-mode read client.
 *
 * Calls the same internal API (`api.payroll.justworks.com/data/*`) that the
 * justworks.com webapp uses, authenticated with a session cookie from
 * signing in. This is a bridge until Partner API
 * credentials are issued; once they are, switch `JW_CLIENT_MODE=partner`.
 *
 * Implements `JustworksReadClient` so the sync orchestrator is agnostic to
 * which implementation it's talking to.
 */

import type { Logger } from "../logger.ts";
import type { JustworksMember } from "../types/justworks.ts";
import { mergeCookies } from "../webapp/cookies.ts";
import { APP_HEADERS } from "../webapp/login.ts";
import type { WebappSession } from "../webapp/store.ts";
import { fetchWithRetry, HttpError, httpError } from "./http.ts";
import type { JustworksReadClient } from "./types.ts";

/** A non-empty string, or undefined. */
/** Justworks' label for a member with no office. */
const REMOTE = "Remote (work from home)";

const text = (v: unknown) =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
/** YYYY-MM-DD (a timestamp's date part); anything else is dropped. */
const isoDate = (v: unknown) => text(v)?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];

/** One group of the directory (employees, contractors, …), split by department. */
interface DirectoryGroup {
  departments?:
    | { members?: { member_id: string; member_type?: string }[] | null }[]
    | null;
}

/**
 * Resolves the current session on each request. Returning `null` means no
 * session is available (not yet bootstrapped or cleared via the admin UI);
 * the client treats that as expired.
 */

export interface JustworksWebappClientOptions {
  baseUrl: string;
  sessionProvider: () => Promise<WebappSession | null>;
  /** Persists the session cookie after Justworks rotates it (every response does). */
  saveCookie?: (cookie: string) => Promise<void>;
  /** Signs in again and stores the new session; false when that isn't possible. */
  reauthenticate?: () => Promise<boolean>;
  /** Contractors are synced only with an address on this domain in their Justworks notes. */
  emailDomain: string;
  /** Title of the contractor note holding the work email (case-insensitive). */
  contractorEmailNote: string;
  /** Labels of custom fields (employees) or notes (contractors) to read. */
  justworksFields?: string[];
  logger: Logger;
}

/** Thrown when the session cookie is no longer valid (401/403). */
export class JustworksSessionExpiredError extends Error {
  override name = "JustworksSessionExpiredError";
}

/** Thrown when the webapp returns HTML (bot-check / CAPTCHA) instead of JSON. */
export class JustworksBotCheckError extends Error {
  override name = "JustworksBotCheckError";
}

export class JustworksWebappClient implements JustworksReadClient {
  private readonly baseUrl: string;
  private readonly sessionProvider: () => Promise<WebappSession | null>;
  private readonly saveCookie?: (cookie: string) => Promise<void>;
  private readonly reauthenticate?: () => Promise<boolean>;
  private readonly emailDomain: string;
  private readonly contractorEmailNote: string;
  private readonly justworksFields: Set<string>;
  /** The sign-in in progress, shared by every request that needs it. */
  private signingIn?: Promise<boolean>;
  private readonly logger: Logger;

  constructor(opts: JustworksWebappClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, "");
    this.sessionProvider = opts.sessionProvider;
    this.saveCookie = opts.saveCookie;
    this.reauthenticate = opts.reauthenticate;
    this.emailDomain = opts.emailDomain;
    this.contractorEmailNote = opts.contractorEmailNote.toLowerCase();
    this.justworksFields = new Set(
      (opts.justworksFields ?? []).map((l) => l.toLowerCase()),
    );
    this.logger = opts.logger;
  }

  async listCurrentMembers(): Promise<JustworksMember[]> {
    // The directory is a slim list grouped by kind; fetch admin-details per
    // member for a complete record. Employees and contractors are synced;
    // third-party admins aren't staff.
    const directory = await this.apiRequest<{
      employees?: DirectoryGroup;
      contractors?: DirectoryGroup;
    }>(
      (session) =>
        `/data/companies/${encodeURIComponent(session.companyId)}/manage-people`,
    );
    const entries = (group?: DirectoryGroup) =>
      (group?.departments ?? []).flatMap((d) => d.members ?? []);
    const employees = entries(directory.employees);
    const employeeIds = employees.map((m) => m.member_id);
    const contractorIds = entries(directory.contractors).map(
      (m) => m.member_id,
    );
    // Justworks shows international employees as "limited access".
    const limited = new Set(
      employees
        .filter(
          (m) => m.member_type?.toLowerCase() === "international_employee",
        )
        .map((m) => m.member_id),
    );

    this.logger.info("Fetched webapp member directory", {
      employees: employeeIds.length,
      contractors: contractorIds.length,
    });

    // The company's offices, fetched once and only if a position names none.
    let officeNames: Promise<Map<string, string>> | undefined;
    const officeOf = async (id: string) => {
      const position = await this.currentPosition(id);
      const name = text(position?.office_name);
      const officeId = text(position?.office_id);
      if (name || !officeId) return name ?? REMOTE;
      officeNames ??= this.officeNames();
      return (await officeNames).get(officeId) ?? REMOTE;
    };

    const members: JustworksMember[] = [];
    for (const id of employeeIds) {
      const member = {
        ...(await this.getMember(id)),
        office: await officeOf(id),
        justworks_fields: await this.customFields(id),
      };
      members.push(
        limited.has(id) ? { ...member, limited_access: true } : member,
      );
    }
    for (const id of contractorIds) {
      const contractor = await this.getContractor(id);
      if (contractor)
        members.push({ ...contractor, office: await officeOf(id) });
    }
    return members;
  }

  /** A contractor has no work email in Justworks: it's the address on the domain in their work-email note. */
  private async getContractor(id: string): Promise<JustworksMember | null> {
    const { admin_notes } = await this.apiRequest<{
      admin_notes?: { title?: string; value?: string }[];
    }>(`/data/members/${encodeURIComponent(id)}/admin-notes`);
    const domain = this.emailDomain.replace(/[.\\]/g, "\\$&");
    const address = (admin_notes ?? [])
      .filter((n) => n.title?.trim().toLowerCase() === this.contractorEmailNote)
      .map(
        (n) => n.value?.match(new RegExp(`[\\w.+-]+@${domain}\\b`, "i"))?.[0],
      )
      .find(Boolean);
    const member = {
      ...(await this.getMember(id)),
      justworks_fields: this.listed(
        (admin_notes ?? []).map((n) => [n.title, n.value]),
      ),
    };
    if (!address) {
      this.logger.warn("Contractor skipped: no work email note", {
        justworksId: id,
        name: `${member.given_name} ${member.family_name}`,
        note: this.contractorEmailNote,
      });
      return null;
    }
    return {
      ...member,
      is_contractor: true,
      emails: [
        { type: "WORK", address: address.toLowerCase() },
        ...member.emails.filter((e) => e.type !== "WORK"),
      ],
    };
  }

  /** An employee's listed custom fields (Additional personal information). */
  private async customFields(
    id: string,
  ): Promise<Record<string, string> | undefined> {
    if (!this.justworksFields.size) return undefined;
    const fields = await this.apiRequest<
      { label?: string; values?: unknown[] }[]
    >(`/data/members/${encodeURIComponent(id)}/custom-fields`);
    return this.listed(fields.map((f) => [f.label, f.values?.[0]]));
  }

  /** The non-empty values of the JUSTWORKS_*_FIELDS labels, by lowercased label. */
  private listed(
    pairs: [unknown, unknown][],
  ): Record<string, string> | undefined {
    const found = pairs.flatMap(([label, value]) => {
      const key = text(label)?.toLowerCase();
      const v = text(value);
      return key && v && this.justworksFields.has(key) ? [[key, v]] : [];
    });
    return found.length ? Object.fromEntries(found) : undefined;
  }

  /**
   * The member's current position (office), or undefined when Justworks has no
   * work history for them (contractors). The response also carries pay; only
   * the position is kept.
   */
  private async currentPosition(
    id: string,
  ): Promise<Record<string, unknown> | undefined> {
    try {
      const history = await this.apiRequest<{
        current_position?: Record<string, unknown> | null;
      }>(`/data/members/${encodeURIComponent(id)}/work-history`);
      return history.current_position ?? undefined;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return undefined;
      throw err;
    }
  }

  /** Office names by ID, from the company. */
  private async officeNames(): Promise<Map<string, string>> {
    const company = await this.apiRequest<{
      offices?: { office_id?: string; name?: string }[];
    }>((session) => `/data/companies/${encodeURIComponent(session.companyId)}`);
    return new Map(
      (company.offices ?? []).flatMap((o) => {
        const [id, name] = [text(o.office_id), text(o.name)];
        return id && name ? [[id, name]] : [];
      }),
    );
  }

  async getMember(id: string): Promise<JustworksMember> {
    const raw = await this.apiRequest<Record<string, unknown>>(
      `/data/members/${encodeURIComponent(id)}/admin-details`,
    );
    return this.toJustworksMember(raw);
  }

  /** GET with session headers; surfaces session-expired and bot-check responses as typed errors. */
  private async apiRequest<T>(
    route: string | ((session: WebappSession) => string),
    retried = false,
  ): Promise<T> {
    const session = await this.sessionProvider();
    if (session === null) {
      if (!retried && (await this.signInAgain())) {
        return this.apiRequest(route, true);
      }
      throw new JustworksSessionExpiredError(
        "No webapp session available — sign in on the admin page (/)",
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
        `Justworks ${response.status} on ${path} — sign in again`,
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

  private authHeaders(session: WebappSession): Record<string, string> {
    return {
      Cookie: session.cookie,
      "X-Active-Company-Id": session.companyId,
      ...APP_HEADERS,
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

    // A scheduled termination keeps the member active through their last day.
    // Dates are UTC, so wait for the day after it to be over in UTC: still the
    // last day's evening in the Americas otherwise.
    const ending = raw.termination_status;
    const lastDay = isoDate(
      (ending as { last_day?: unknown } | null)?.last_day,
    );
    const yesterday = new Date(Date.now() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    const status =
      raw.is_terminated === true ||
      (ending && (!lastDay || lastDay < yesterday))
        ? "TERMINATED"
        : raw.member_status === "active"
          ? "ACTIVE"
          : "ON_LEAVE";

    const home = (
      raw.address as { home_address?: Record<string, unknown> } | null
    )?.home_address;
    const homeCity = text(home?.city);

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
      employment_status: status,
      manager_id: text(raw.manager_member_id),
      office: text((raw.office as { name?: unknown } | null)?.name),
      home_city: homeCity,
      home_region:
        homeCity &&
        (text(home?.state) ??
          text((raw.location as { name?: unknown } | null)?.name)),
      employee_id: text(raw.company_assigned_id),
      start_date: isoDate(raw.start_date),
      photo_url: text(raw.profile_picture_url),
      last_day: lastDay,
    };
  }
}
