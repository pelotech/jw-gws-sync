/** Sync orchestrator — coordinates full and single-member syncs */

import { randomInt } from "node:crypto";
import type {
  GoogleWorkspaceClient,
  UserSchemaField,
} from "./clients/google.ts";
import type { JustworksReadClient } from "./clients/types.ts";
import type { Config } from "./config.ts";
import {
  computeSyncActions,
  fieldNameOf,
  justworksIdOf,
  linkedUsers,
  planMember,
  suspendOrSkip,
  toCanonical,
} from "./diff.ts";
import { type EmailGenerator, workEmailOn } from "./email.ts";
import type { GroupManager } from "./groups.ts";
import {
  changeLine,
  emailOf,
  historyEntry,
  type SyncHistory,
} from "./history.ts";
import type { Logger } from "./logger.ts";
import { SentNotices } from "./notices.ts";
import type { GoogleUser, UpdateUserPayload } from "./types/google.ts";
import type {
  CanonicalMember,
  NoticeType,
  SyncAction,
  SyncResult,
  UserChanges,
} from "./types/internal.ts";
import type { JustworksMember } from "./types/justworks.ts";

const PASSWORD_CHARS =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*";

const SUMMARY_KEY = {
  CREATE: "created",
  UPDATE: "updated",
  SUSPEND: "suspended",
  SKIP_PROTECTED: "skipped",
  NO_CHANGE: "unchanged",
} as const;

/**
 * The Google user fields this sync owns, built from a member. Google replaces
 * whole lists on update, so an existing user's entries the sync doesn't own
 * (other phones, organizations and external IDs) are carried over.
 */
function googleFields(
  m: CanonicalMember,
  existing?: GoogleUser,
  changes?: Record<string, unknown>,
) {
  const primaryOrg = existing?.organizations?.find((o) => o.primary);
  // Title, department and type of employee share one entry: keep what isn't changing.
  const take = (key: string) => !changes || key in changes;
  return {
    name: { givenName: m.givenName, familyName: m.familyName },
    organizations: [
      ...(existing?.organizations?.filter((o) => !o.primary) ?? []),
      {
        ...primaryOrg,
        title: take("jobTitle") ? m.jobTitle : primaryOrg?.title,
        department: take("department") ? m.department : primaryOrg?.department,
        description: take("employeeType")
          ? m.employeeType
          : primaryOrg?.description,
        primary: true,
      },
    ],
    phones: [
      ...(existing?.phones?.filter((p) => p.type !== "work") ?? []),
      ...(m.workPhone ? [{ value: m.workPhone, type: "work" }] : []),
    ],
    relations: [
      ...(existing?.relations?.filter((r) => r.type !== "manager") ?? []),
      ...(m.manager ? [{ type: "manager", value: m.manager }] : []),
    ],
    orgUnitPath: m.orgUnitPath,
    recoveryEmail: m.recoveryEmail,
    externalIds: [
      ...(existing?.externalIds?.filter(
        (e) =>
          (e.type !== "custom" || e.customType !== "justworks_id") &&
          (e.type !== "organization" || !m.employeeId),
      ) ?? []),
      { type: "custom", customType: "justworks_id", value: m.justworksId },
      ...(m.employeeId ? [{ type: "organization", value: m.employeeId }] : []),
    ],
    locations: [
      ...(existing?.locations?.filter((l) => l.type !== "desk") ?? []),
      ...(m.location
        ? [{ type: "desk", area: m.location, buildingId: m.location }]
        : []),
    ],
    addresses: [
      ...(existing?.addresses?.filter((a) => a.type !== "work") ?? []),
      ...(m.workAddress ? [{ type: "work", ...m.workAddress }] : []),
    ],
    ...justworksSet(m, existing, take),
  };
}

/**
 * The Google property each change is written through. `satisfies` makes a new
 * change key fail to compile until it's mapped here.
 */
const GOOGLE_PROPERTY = {
  givenName: "name",
  familyName: "name",
  jobTitle: "organizations",
  department: "organizations",
  employeeType: "organizations",
  workPhone: "phones",
  recoveryEmail: "recoveryEmail",
  orgUnitPath: "orgUnitPath",
  manager: "relations",
  externalId: "externalIds",
  employeeId: "externalIds",
  location: "locations",
  workAddress: "addresses",
  startDate: "customSchemas",
  justworksFields: "customSchemas",
} as const satisfies Record<
  Exclude<keyof UserChanges, "suspended">,
  keyof UpdateUserPayload
>;

/** Google's Justworks field set: the start date and the JUSTWORKS_*_FIELDS, keeping values not changing. */
function justworksSet(
  m: CanonicalMember,
  existing: GoogleUser | undefined,
  take: (key: string) => boolean,
) {
  const values = {
    ...existing?.customSchemas?.Justworks,
    ...(take("startDate") && m.startDate && { startDate: m.startDate }),
    ...(take("justworksFields") && m.justworksFields),
  };
  return Object.keys(values).length
    ? { customSchemas: { Justworks: values } }
    : {};
}

/** Who a welcome email goes to: recoveryEmail is the one Google has. */
export type WelcomeEntry = Pick<
  CanonicalMember,
  "givenName" | "familyName" | "primaryEmail" | "recoveryEmail"
>;

export class SyncOrchestrator {
  private jw: JustworksReadClient;
  private gws: GoogleWorkspaceClient;
  private emailGenerator: EmailGenerator;
  private groupManager: GroupManager;
  private config: Config;
  private logger: Logger;
  private readonly history?: SyncHistory;
  private schemaReady = false;
  private schemaWarned = false;
  private readonly photoFailed = new Set<string>();
  private readonly notices: SentNotices;
  /** Serializes full and webhook syncs so they never write Google concurrently. */
  private queue: Promise<unknown> = Promise.resolve();
  /** What each admin email last said, so a repeat every sync is sent once, across restarts too. */
  private emailed: Record<"errors" | "changes", string>;
  /** The last full sync, for the admin page. */
  lastRun?: { finishedAt: string; durationMs: number; result: SyncResult };
  /** Linked, active Google accounts with a recovery email in Google, as of the last full sync. */
  welcomeList: WelcomeEntry[] = [];

  constructor(
    jw: JustworksReadClient,
    gws: GoogleWorkspaceClient,
    emailGenerator: EmailGenerator,
    groupManager: GroupManager,
    config: Config,
    logger: Logger,
    history?: SyncHistory,
    notices = new SentNotices(),
  ) {
    this.history = history;
    this.notices = notices;
    const last = history?.recent()[0];
    this.emailed = {
      errors: last?.errors.join("\n") ?? "",
      changes: last?.changes.map(changeLine).join("\n") ?? "",
    };
    this.jw = jw;
    this.gws = gws;
    this.emailGenerator = emailGenerator;
    this.groupManager = groupManager;
    this.config = config;
    this.logger = logger;
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Full sync: called by the scheduler. Never throws; failures land in `errors`. */
  fullSync(): Promise<SyncResult> {
    return this.exclusive(async () => {
      const started = Date.now();
      const result = await this.runFullSync();
      this.lastRun = {
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - started,
        result,
      };
      const entry = historyEntry(result, this.lastRun.finishedAt);
      await this.history?.record(entry).catch((err: unknown) =>
        this.logger.error("Saving sync history failed", {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      const { dryRun } = this.config;
      const n = entry.changes.length;
      await this.emailAdmins(
        "errors",
        entry.errors,
        "jw-gws-sync: sync failed",
        `The last Justworks → Google sync${dryRun ? " (dry run)" : ""} had errors:`,
      );
      await this.emailAdmins(
        "changes",
        entry.changes.map(changeLine),
        `jw-gws-sync: ${n} change${n === 1 ? "" : "s"}`,
        dryRun
          ? "The last Justworks → Google sync (dry run) would make these changes:"
          : "The last Justworks → Google sync made these changes:",
      );
      return result;
    });
  }

  private async runFullSync(): Promise<SyncResult> {
    const { dryRun } = this.config;
    const result: SyncResult = {
      actions: [],
      errors: [],
      summary: {
        created: 0,
        updated: 0,
        suspended: 0,
        skipped: 0,
        unchanged: 0,
        errored: 0,
      },
      dryRun,
    };

    try {
      // The webapp lists leavers until Justworks moves them; past their last
      // day they're TERMINATED and their accounts are suspended like the rest.
      const listed = await this.jw.listCurrentMembers();
      const all = listed.filter((m) => m.employment_status !== "TERMINATED");
      const members = all.filter((m) => this.inScope(m));
      const outOfScope = new Set(
        all.filter((m) => !members.includes(m)).map((m) => m.id),
      );
      this.logger.info("Justworks members in scope", {
        fetched: listed.length,
        inScope: members.length,
      });
      const googleUsers = await this.gws.listUsers();
      const linked = linkedUsers(googleUsers);
      const protectedEmails = await this.fetchProtectedEmails();

      this.emailGenerator.resetBatchCache();
      const canonical: CanonicalMember[] = [];
      for (const member of members) {
        canonical.push(await this.toCanonical(member, linked));
      }
      // A manager is found among this run's people, by their Justworks ID.
      const emailById = new Map(
        canonical.map((c) => [c.justworksId, c.primaryEmail]),
      );
      members.forEach((member, i) => {
        canonical[i].manager = emailById.get(member.manager_id ?? "");
      });
      const welcomeList = welcomeEntries(canonical, googleUsers);
      this.welcomeList = welcomeList;
      // Without the custom fields, Google gets no start date or Justworks fields.
      const forGoogle = (await this.justworksFieldsReady(canonical))
        ? canonical
        : canonical.map((m) => ({
            ...m,
            startDate: undefined,
            justworksFields: undefined,
          }));
      const planned = computeSyncActions(
        forGoogle,
        googleUsers,
        protectedEmails,
        this.config,
      );

      const suspendCount = planned.filter((a) => a.type === "SUSPEND").length;
      if (suspendCount > this.config.maxDeletesPerSync) {
        const error = `Circuit breaker: ${suspendCount} suspensions exceed max of ${this.config.maxDeletesPerSync}`;
        this.logger.error("Circuit breaker triggered", { suspendCount });
        result.errors.push({ error });
      } else {
        for (const action of planned) {
          try {
            await this.apply(action);
            // Kept only once applied: a failure or a tripped breaker isn't done.
            result.actions.push(action);
            result.summary[SUMMARY_KEY[action.type]]++;
          } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            result.errors.push({ action, error });
            this.logger.error("Action failed", { type: action.type, error });
          }
        }
        const created = new Set(
          result.actions.flatMap((a) =>
            a.type === "CREATE" ? [a.member.justworksId] : [],
          ),
        );
        await this.syncPhotos(canonical, googleUsers, created, result);
        await this.firstDayEmails(canonical, welcomeList, created, result);
        await this.lastDayNotices(canonical, googleUsers, result);
        const groups = await this.groupManager.syncGroups(
          canonical,
          removableEmails(googleUsers, outOfScope, protectedEmails),
        );
        result.errors.push(...groups.errors.map((error) => ({ error })));
        result.counts = {
          justworksFetched: listed.length,
          justworksInScope: members.length,
          googleUsers: googleUsers.length,
          googleLinked: linked.size,
          groupsCreated: groups.groupsCreated,
          groupMembersAdded: groups.membersAdded,
          groupMembersRemoved: groups.membersRemoved,
        };
        this.logger.info("Group sync complete", {
          groupsCreated: groups.groupsCreated,
          membersAdded: groups.membersAdded,
          membersRemoved: groups.membersRemoved,
          errors: groups.errors.length,
        });
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.logger.error("Full sync failed", { error });
      result.errors.push({ error });
    }

    result.summary.errored = result.errors.length;
    return result;
  }

  /**
   * Single-member sync: called by the webhook handler. Group membership is
   * left to the next full sync, which sees every member of the group.
   * Webhooks are partner mode only, whose members have no manager, start date
   * or Justworks fields, so those full-sync steps aren't needed here.
   */
  syncMember(justworksId: string): Promise<SyncAction> {
    return this.exclusive(async () => {
      const member = await this.jw.getMember(justworksId);
      if (!this.inScope(member)) {
        this.logger.info("Member out of sync scope", { justworksId });
        return { type: "NO_CHANGE", email: "" };
      }

      // Addresses resolved by an earlier run's failed creates must not count as taken.
      this.emailGenerator.resetBatchCache();
      const googleUsers = await this.gws.listUsers();
      const linked = linkedUsers(googleUsers).get(member.id);
      let action: SyncAction;
      if (member.employment_status === "TERMINATED") {
        // Suspend the linked account; never create one.
        if (!linked || linked.suspended) {
          action = { type: "NO_CHANGE", email: linked?.primaryEmail ?? "" };
        } else {
          const protectedEmails = await this.fetchProtectedEmails();
          action = suspendOrSkip(
            linked.primaryEmail,
            justworksId,
            protectedEmails,
          );
        }
      } else {
        const canonical = await this.toCanonical(
          member,
          new Map(linked ? [[member.id, linked]] : []),
        );
        action = planMember(canonical, googleUsers, this.config);
      }
      await this.apply(action);
      return action;
    });
  }

  /**
   * Whether Google's Justworks field set has every field the sync writes (the
   * start date and the public and private JUSTWORKS fields), each seen by the
   * configured people. Missing or changed ones are saved now and used from the
   * next sync, once Google knows them. The scope is optional, so a failure
   * is one warning per restart, not an error.
   */
  private async justworksFieldsReady(
    members: CanonicalMember[],
  ): Promise<boolean> {
    if (
      this.schemaReady ||
      !members.some((m) => m.startDate || m.justworksFields)
    ) {
      return true;
    }
    const field = (
      label: string,
      readAccessType: UserSchemaField["readAccessType"],
    ): UserSchemaField => ({
      fieldName: fieldNameOf(label),
      displayName: label,
      fieldType: "STRING",
      readAccessType,
    });
    const wanted: UserSchemaField[] = [
      {
        fieldName: "startDate",
        displayName: "Start date",
        fieldType: "DATE",
        readAccessType: "ADMINS_AND_SELF",
      },
      ...this.config.justworksPrivateFields.map((l) =>
        field(l, "ADMINS_AND_SELF"),
      ),
      ...this.config.justworksPublicFields.map((l) =>
        field(l, "ALL_DOMAIN_USERS"),
      ),
    ];
    try {
      const have = (await this.gws.userSchemaFields()) ?? [];
      // Missing, or seen by different people than configured.
      const changed = wanted.filter(
        (f) =>
          !have.some(
            (h) =>
              h.fieldName === f.fieldName &&
              h.readAccessType === f.readAccessType,
          ),
      );
      this.schemaReady = !changed.length;
      if (this.schemaReady) return true;
      const names = changed.map(
        (f) =>
          `${f.displayName} (${f.readAccessType === "ALL_DOMAIN_USERS" ? "public" : "private"})`,
      );
      if (this.config.dryRun) {
        this.logger.info("[DRY RUN] Would save Justworks fields in Google", {
          fields: names,
        });
      } else {
        await this.gws.saveUserSchemaFields(changed);
        this.logger.info("Saved Justworks fields in Google", { fields: names });
      }
    } catch (err) {
      if (!this.schemaWarned) {
        this.schemaWarned = true;
        this.logger.warn(
          "Justworks fields unavailable in Google; start dates and the JUSTWORKS fields aren't synced (needs the admin.directory.userschema scope)",
          { error: err instanceof Error ? err.message : String(err) },
        );
      }
    }
    return false;
  }

  /** The welcome email again on the start date, once; not for an account made today. */
  private async firstDayEmails(
    members: CanonicalMember[],
    welcomeList: WelcomeEntry[],
    created: Set<string>,
    result: SyncResult,
  ): Promise<void> {
    if (!this.config.welcomeEmailEnabled) return;
    // shortcut: dates are UTC, so "today" turns over at 00:00 UTC; fine for a whole-day email.
    const today = isoDay(0);
    for (const m of members) {
      const key = `first-day:${m.justworksId}:${m.startDate}`;
      if (m.startDate !== today || this.notices.has(key)) continue;
      if (created.has(m.justworksId)) {
        if (!this.config.dryRun) await this.notices.add(key);
        continue;
      }
      // Active accounts with a recovery email in Google, as for resending.
      const entry = welcomeList.find(
        (w) => w.primaryEmail.toLowerCase() === m.primaryEmail,
      );
      if (!entry) continue;
      await this.notify(result, key, "FIRST_DAY_EMAIL", m.primaryEmail, () =>
        this.gws.sendMail(
          this.sender,
          entry.recoveryEmail ?? "",
          "Welcome: it's your first day",
          welcomeText(entry, true),
        ),
      );
    }
  }

  /**
   * A generic heads-up to the manager before someone's last day: no name or
   * date, so a misdirected one tells nothing. Guarded against bad data: a
   * date in the window (the client drops malformed ones), an active manager
   * who isn't the person, and no more than MAX_DELETES_PER_SYNC at once (more
   * means something's wrong). One that can't go is reported to the admins once.
   */
  private async lastDayNotices(
    members: CanonicalMember[],
    googleUsers: GoogleUser[],
    result: SyncResult,
  ): Promise<void> {
    const days = this.config.lastDayNoticeDays;
    if (!days) return;
    const [today, until] = [isoDay(0), isoDay(days)];
    const byEmail = usersByEmail(googleUsers);
    const due = members.filter(
      (m) =>
        m.lastDay &&
        m.lastDay >= today &&
        m.lastDay <= until &&
        !this.notices.has(`last-day:${m.justworksId}:${m.lastDay}`),
    );
    const sendable: CanonicalMember[] = [];
    for (const m of due) {
      const manager = m.manager && byEmail.get(m.manager);
      if (manager && !manager.suspended && m.manager !== m.primaryEmail) {
        sendable.push(m);
        continue;
      }
      const key = `last-day-unsent:${m.justworksId}:${m.lastDay}`;
      if (this.notices.has(key)) continue;
      result.errors.push({
        error: `Last-day notice for ${m.primaryEmail} not sent: no active manager in Google`,
      });
      if (!this.config.dryRun) await this.notices.add(key);
    }
    if (sendable.length > this.config.maxDeletesPerSync) {
      const error = `${sendable.length} last-day notices exceed MAX_DELETES_PER_SYNC (${this.config.maxDeletesPerSync}); none sent. Check the last days in Justworks.`;
      result.errors.push({ error });
      this.logger.error("Last-day notices held back", {
        count: sendable.length,
      });
      return;
    }
    for (const m of sendable) {
      const manager = m.manager ?? "";
      await this.notify(
        result,
        `last-day:${m.justworksId}:${m.lastDay}`,
        "LAST_DAY_NOTICE",
        m.primaryEmail,
        () =>
          this.gws.sendMail(
            this.sender,
            manager,
            "Upcoming last day on your team",
            LAST_DAY_TEXT,
          ),
      );
    }
  }

  /** Send one notice once: only logged in a dry run; a failure is an error and is tried again next sync. */
  private async notify(
    result: SyncResult,
    key: string,
    type: NoticeType,
    about: string,
    send: () => Promise<void>,
  ): Promise<void> {
    if (this.config.dryRun) {
      this.logger.info(`[DRY RUN] Would send ${type}`, { email: about });
    } else {
      try {
        await send();
        await this.notices.add(key);
        this.logger.info(`Sent ${type}`, { email: about });
      } catch (err) {
        const error = `${type} ${about}: ${err instanceof Error ? err.message : String(err)}`;
        result.errors.push({ error });
        this.logger.error("Notice failed", { error });
        return;
      }
    }
    result.notices = [...(result.notices ?? []), { type, email: about }];
  }

  /** Justworks photos for accounts with no Google photo yet; never replaces one. */
  private async syncPhotos(
    members: CanonicalMember[],
    googleUsers: GoogleUser[],
    created: Set<string>,
    result: SyncResult,
  ): Promise<void> {
    if (!this.config.syncPhoto) return;
    const byEmail = usersByEmail(googleUsers);
    for (const m of members) {
      const user = byEmail.get(m.primaryEmail.toLowerCase());
      if (!m.photoUrl || user?.thumbnailPhotoUrl || user?.suspended) continue;
      if (!user && !created.has(m.justworksId)) continue; // its creation failed
      if (this.config.dryRun) {
        this.logger.info("[DRY RUN] Would copy profile photo", {
          email: m.primaryEmail,
        });
        continue;
      }
      try {
        await this.gws.copyPhoto(m.primaryEmail, m.photoUrl);
        this.logger.info("Copied profile photo", { email: m.primaryEmail });
      } catch (err) {
        // Tried again each sync, but reported once until a restart.
        const error = `Photo for ${m.primaryEmail}: ${err instanceof Error ? err.message : String(err)}`;
        if (!this.photoFailed.has(m.justworksId)) {
          this.photoFailed.add(m.justworksId);
          result.errors.push({ error });
        }
        this.logger.warn("Copying profile photo failed", { error });
      }
    }
  }

  /** A linked member keeps their Google address; only new members get one generated. */
  private async toCanonical(
    member: JustworksMember,
    linked: Map<string, GoogleUser>,
  ): Promise<CanonicalMember> {
    const user = linked.get(member.id);
    if (user) this.warnIfWorkEmailMoved(member, user);
    const email =
      user?.primaryEmail.toLowerCase() ??
      (await this.emailGenerator.resolveEmail(member));
    return toCanonical(member, email, this.config.defaultOrgUnitPath);
  }

  /** Accounts are never renamed: flag a Justworks work email that's neither the address nor an alias. */
  private warnIfWorkEmailMoved(member: JustworksMember, user: GoogleUser) {
    const work = workEmailOn(member, this.config.emailDomain);
    const known = [user.primaryEmail, ...(user.aliases ?? [])].map((a) =>
      a.toLowerCase(),
    );
    if (work && !known.includes(work)) {
      this.logger.warn(
        "Work email in Justworks differs from the linked Google account; not renamed",
        { justworksId: member.id, google: user.primaryEmail, justworks: work },
      );
    }
  }

  /** Sends a listed person the welcome email again, e.g. after their personal email was added. */
  async sendWelcome(primaryEmail: string): Promise<void> {
    if (!this.config.welcomeEmailEnabled) {
      throw new Error("Welcome emails are disabled (WELCOME_EMAIL_ENABLED)");
    }
    const m = this.welcomeList.find((x) => x.primaryEmail === primaryEmail);
    if (!m) throw new Error(`No recovery email in Google for ${primaryEmail}`);
    await this.mailWelcome(m);
  }

  /** A new account's welcome email (createUser just set this recovery email); a failed send is logged, not fatal. */
  private async welcomeNewAccount(m: CanonicalMember): Promise<void> {
    if (!this.config.welcomeEmailEnabled || !m.recoveryEmail) return;
    try {
      await this.mailWelcome(m);
    } catch (err) {
      this.logger.error("Welcome email failed", {
        email: m.primaryEmail,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private get sender(): string {
    return this.config.welcomeEmailFrom || this.config.googleAdminEmail[0];
  }

  /**
   * Email the sender and every admin, also in a dry run (to see problems and
   * plans before going live), and again only when the lines change.
   */
  private async emailAdmins(
    kind: keyof SyncOrchestrator["emailed"],
    lines: string[],
    subject: string,
    intro: string,
  ): Promise<void> {
    const text = lines.join("\n");
    if (text === this.emailed[kind]) return;
    this.emailed[kind] = text;
    if (!text || !this.config.adminEmails.has(kind)) return;
    const to = [...new Set([this.sender, ...this.config.googleAdminEmail])];
    try {
      await this.gws.sendMail(
        this.sender,
        to.join(", "),
        subject,
        `${intro}\n\n${text}\n\nThe admin page has the full log and history. You get this again only when it changes.\n`,
        true,
      );
    } catch (err) {
      this.logger.error(`Admin email (${kind}) failed`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async mailWelcome(m: WelcomeEntry): Promise<void> {
    await this.gws.sendMail(
      this.sender,
      m.recoveryEmail ?? "",
      "Your new Google account",
      welcomeText(m),
    );
    this.logger.info("Sent welcome email", { email: m.primaryEmail });
  }

  /** Execute one action, or only log it in dry-run mode. */
  private async apply(action: SyncAction): Promise<void> {
    if (action.type === "NO_CHANGE") return;
    if (this.config.dryRun) {
      // Only what would change: the person's Google profile stays out of the logs.
      this.logger.info(
        `[DRY RUN] ${action.type}`,
        action.type === "UPDATE"
          ? { email: action.email, changes: action.changes }
          : { email: emailOf(action) },
      );
      return;
    }
    switch (action.type) {
      case "CREATE": {
        const m = action.member;
        await this.gws.createUser({
          primaryEmail: m.primaryEmail,
          ...googleFields(m),
          password: Array.from(
            { length: 24 },
            () => PASSWORD_CHARS[randomInt(PASSWORD_CHARS.length)],
          ).join(""),
          changePasswordAtNextLogin: true,
        });
        this.logger.info("Created user", {
          email: m.primaryEmail,
          justworksId: m.justworksId,
        });
        await this.welcomeNewAccount(m);
        break;
      }
      case "UPDATE": {
        const { changes } = action;
        const f: UpdateUserPayload = googleFields(
          action.member,
          action.user,
          changes,
        );
        const payload: UpdateUserPayload = {};
        for (const key of Object.keys(changes) as (keyof UserChanges)[]) {
          if (key === "suspended") continue;
          const property = GOOGLE_PROPERTY[key];
          Object.assign(payload, { [property]: f[property] });
        }
        // Google clears the field on an empty string; undefined would be dropped.
        if ("recoveryEmail" in changes) {
          payload.recoveryEmail = f.recoveryEmail ?? "";
        }
        if ("suspended" in changes) {
          Object.assign(payload, {
            suspended: false,
            includeInGlobalAddressList: true,
          });
        }
        await this.gws.updateUser(action.email, payload);
        this.logger.info("Updated user", {
          email: action.email,
          changed: Object.keys(action.changes),
        });
        break;
      }
      case "SUSPEND":
        await this.gws.suspendUser(action.email);
        this.logger.info("Suspended user", {
          email: action.email,
          justworksId: action.justworksId,
        });
        break;
      case "SKIP_PROTECTED":
        this.logger.info("Skipped protected user", {
          email: action.email,
          justworksId: action.justworksId,
        });
        break;
    }
  }

  private inScope(member: JustworksMember): boolean {
    const name = member.department?.name;
    if (this.config.syncDepartments === "*") return true;
    if (!name) return this.config.syncIncludeNoDepartment;
    return this.config.syncDepartments.has(name.toLowerCase());
  }

  /** Emails in the protected group; throws if the configured group doesn't exist. */
  private async fetchProtectedEmails(): Promise<Set<string>> {
    const emails = new Set(this.config.googleAdminEmail);
    if (this.config.protectedGroup) {
      const members = await this.gws.listGroupMembers(
        this.config.protectedGroup,
      );
      for (const m of members) if (m.email) emails.add(m.email.toLowerCase());
    }
    return emails;
  }
}

const LAST_DAY_TEXT = `Hi,

Someone on your team has an upcoming last day. Please check with HR about handing over their work.

This email was sent automatically.
`;

/** YYYY-MM-DD (UTC), `days` from today. */
const isoDay = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/**
 * In-scope people's active accounts with a recovery email, stamped or matched
 * by address (a dry run never stamps): Google's recovery email is where the
 * reset code goes.
 */
function welcomeEntries(
  members: CanonicalMember[],
  googleUsers: GoogleUser[],
): WelcomeEntry[] {
  const emails = new Set(members.map((m) => m.primaryEmail));
  return googleUsers
    .filter(
      (u) =>
        emails.has(u.primaryEmail.toLowerCase()) &&
        u.recoveryEmail &&
        !u.suspended,
    )
    .map((u) => ({
      givenName: u.name?.givenName ?? "",
      familyName: u.name?.familyName ?? "",
      primaryEmail: u.primaryEmail,
      recoveryEmail: u.recoveryEmail,
    }));
}

/**
 * Who the extra groups may drop: linked people who left Justworks, or are in
 * scope but don't belong; never protected or out-of-scope people.
 */
function removableEmails(
  googleUsers: GoogleUser[],
  outOfScope: Set<string>,
  protectedEmails: Set<string>,
): Set<string> {
  return new Set(
    googleUsers
      .filter((u) => {
        const id = justworksIdOf(u);
        return id && !outOfScope.has(id);
      })
      .map((u) => u.primaryEmail.toLowerCase())
      .filter((e) => !protectedEmails.has(e)),
  );
}

const usersByEmail = (users: GoogleUser[]) =>
  new Map(users.map((u) => [u.primaryEmail.toLowerCase(), u]));

/** No password in it: the person sets one through Google's recovery, using this address. */
const welcomeText = (m: WelcomeEntry, firstDay = false) => `Hi ${m.givenName},

Your work Google account is ready: ${m.primaryEmail}

To set your password:
1. Go to https://accounts.google.com and enter ${m.primaryEmail}.
2. Choose "Forgot password?".
3. Google sends a code to this email address. Enter it, then choose a password.

${
  firstDay
    ? "Welcome on your first day! If you've already signed in, you can ignore the steps.\n\nThis email was sent automatically on your start date."
    : "This email was sent automatically when your account was created."
}
`;
