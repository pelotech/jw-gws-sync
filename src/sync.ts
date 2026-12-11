/** Sync orchestrator — coordinates full and single-member syncs */

import { randomInt } from "node:crypto";
import type { GoogleWorkspaceClient } from "./clients/google.ts";
import type { JustworksReadClient } from "./clients/types.ts";
import type { Config } from "./config.ts";
import { computeSyncActions, linkedUsers, toCanonical } from "./diff.ts";
import type { EmailGenerator } from "./email.ts";
import type { GroupManager } from "./groups.ts";
import type { Logger } from "./logger.ts";
import type { GoogleUser } from "./types/google.ts";
import type {
  CanonicalMember,
  FieldModes,
  SyncAction,
  SyncResult,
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
  // Title and department share one entry: keep the one that isn't changing.
  const take = (key: string) => !changes || key in changes;
  return {
    name: { givenName: m.givenName, familyName: m.familyName },
    organizations: [
      ...(existing?.organizations?.filter((o) => !o.primary) ?? []),
      {
        ...primaryOrg,
        title: take("jobTitle") ? m.jobTitle : primaryOrg?.title,
        department: take("department") ? m.department : primaryOrg?.department,
        primary: true,
      },
    ],
    phones: [
      ...(existing?.phones?.filter((p) => p.type !== "work") ?? []),
      ...(m.workPhone ? [{ value: m.workPhone, type: "work" }] : []),
    ],
    orgUnitPath: m.orgUnitPath,
    recoveryEmail: m.recoveryEmail,
    externalIds: [
      ...(existing?.externalIds?.filter(
        (e) => e.type !== "custom" || e.customType !== "justworks_id",
      ) ?? []),
      { type: "custom", customType: "justworks_id", value: m.justworksId },
    ],
  };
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
  /** Serializes full and webhook syncs so they never write Google concurrently. */
  private queue: Promise<unknown> = Promise.resolve();
  /** The errors last emailed, so a failure that repeats every sync is sent once. */
  private emailedErrors = "";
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
  ) {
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
      await this.emailErrors(result);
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
      const all = await this.jw.listCurrentMembers();
      const members = all.filter((m) => this.inScope(m));
      this.logger.info("Justworks members in scope", {
        fetched: all.length,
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
      // In-scope employees' accounts, stamped or matched by address (a dry run
      // never stamps). Google's recovery email is where the reset code goes.
      const employees = new Set(canonical.map((m) => m.primaryEmail));
      this.welcomeList = googleUsers
        .filter(
          (u) =>
            employees.has(u.primaryEmail.toLowerCase()) &&
            u.recoveryEmail &&
            !u.suspended,
        )
        .map((u) => ({
          givenName: u.name?.givenName ?? "",
          familyName: u.name?.familyName ?? "",
          primaryEmail: u.primaryEmail,
          recoveryEmail: u.recoveryEmail,
        }));
      result.actions = computeSyncActions(
        canonical,
        googleUsers,
        protectedEmails,
        this.fieldModes(),
      );

      const suspendCount = result.actions.filter(
        (a) => a.type === "SUSPEND",
      ).length;
      if (suspendCount > this.config.maxDeletesPerSync) {
        const error = `Circuit breaker: ${suspendCount} suspensions exceed max of ${this.config.maxDeletesPerSync}`;
        this.logger.error("Circuit breaker triggered", { suspendCount });
        result.errors.push({ error });
      } else {
        for (const action of result.actions) {
          try {
            await this.apply(action);
            // Counted only once applied: a failure or a tripped breaker isn't done.
            result.summary[SUMMARY_KEY[action.type]]++;
          } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            result.errors.push({ action, error });
            this.logger.error("Action failed", { type: action.type, error });
          }
        }
        const groups = await this.groupManager.syncGroups(canonical, dryRun);
        result.errors.push(...groups.errors.map((error) => ({ error })));
        result.counts = {
          justworksFetched: all.length,
          justworksInScope: members.length,
          googleUsers: googleUsers.length,
          googleLinked: linked.size,
          groupsCreated: groups.groupsCreated.length,
          groupMembersAdded: groups.membersAdded,
          groupMembersRemoved: groups.membersRemoved,
        };
        this.logger.info("Group sync complete", {
          groupsCreated: groups.groupsCreated.length,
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
          action = protectedEmails.has(linked.primaryEmail.toLowerCase())
            ? {
                type: "SKIP_PROTECTED",
                email: linked.primaryEmail,
                justworksId,
                reason: "Admin or protected group member",
              }
            : { type: "SUSPEND", email: linked.primaryEmail, justworksId };
        }
      } else {
        const canonical = await this.toCanonical(
          member,
          new Map(linked ? [[member.id, linked]] : []),
        );
        // The member's own action always comes first.
        action = computeSyncActions(
          [canonical],
          googleUsers,
          new Set(),
          this.fieldModes(),
        )[0];
      }
      await this.apply(action);
      return action;
    });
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
    const domain = `@${this.config.emailDomain.toLowerCase()}`;
    const work = member.emails
      .find(
        (e) => e.type === "WORK" && e.address.toLowerCase().endsWith(domain),
      )
      ?.address.toLowerCase();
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

  /** Emails new or changed sync errors to the sender and admins; a failed send is only logged. */
  private async emailErrors(result: SyncResult): Promise<void> {
    const text = result.errors
      .map(({ action, error }) =>
        action
          ? `${action.type} ${"email" in action ? action.email : action.member.primaryEmail}: ${error}`
          : error,
      )
      .join("\n");
    if (text === this.emailedErrors) return;
    this.emailedErrors = text;
    if (!text || !this.config.errorEmailEnabled) return;
    const to = [...new Set([this.sender, ...this.config.googleAdminEmail])];
    try {
      await this.gws.sendMail(
        this.sender,
        to.join(", "),
        "jw-gws-sync: sync failed",
        `The last Justworks → Google sync${this.config.dryRun ? " (dry run)" : ""} had errors:\n\n${text}\n\nThe admin page has the full log. You get this again only when the errors change.\n`,
        true,
      );
    } catch (err) {
      this.logger.error("Error email failed", {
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
        action.type === "CREATE"
          ? { email: action.member.primaryEmail }
          : action.type === "UPDATE"
            ? { email: action.email, changes: action.changes }
            : { email: action.email },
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
        const f = googleFields(action.member, action.user, action.changes);
        const has = (key: string) => key in action.changes;
        await this.gws.updateUser(action.email, {
          ...((has("givenName") || has("familyName")) && { name: f.name }),
          ...((has("jobTitle") || has("department")) && {
            organizations: f.organizations,
          }),
          ...(has("workPhone") && { phones: f.phones }),
          // Google clears the field on an empty string; undefined would be dropped.
          ...(has("recoveryEmail") && { recoveryEmail: f.recoveryEmail ?? "" }),
          ...(has("orgUnitPath") && { orgUnitPath: f.orgUnitPath }),
          ...(has("externalId") && { externalIds: f.externalIds }),
          ...(has("suspended") && { suspended: false }),
        });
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

  private fieldModes(): FieldModes {
    const c = this.config;
    return {
      name: c.syncName,
      jobTitle: c.syncJobTitle,
      department: c.syncDepartment,
      workPhone: c.syncWorkPhone,
      recoveryEmail: c.syncRecoveryEmail,
      orgUnit: c.syncOrgUnit,
    };
  }

  private inScope(member: JustworksMember): boolean {
    const name = member.department?.name;
    if (this.config.syncDepartments === "*") return true;
    if (!name) return this.config.syncIncludeNoDepartment;
    return this.config.syncDepartments.has(name.toLowerCase());
  }

  /** Emails in the protected group; throws if the configured group doesn't exist. */
  private async fetchProtectedEmails(): Promise<Set<string>> {
    const emails = new Set(
      this.config.googleAdminEmail.map((e) => e.toLowerCase()),
    );
    if (this.config.protectedGroup) {
      const members = await this.gws.listGroupMembers(
        this.config.protectedGroup,
      );
      for (const m of members) emails.add(m.email.toLowerCase());
    }
    return emails;
  }
}

/** No password in it: the person sets one through Google's recovery, using this address. */
const welcomeText = (m: WelcomeEntry) => `Hi ${m.givenName},

Your work Google account is ready: ${m.primaryEmail}

To set your password:
1. Go to https://accounts.google.com and enter ${m.primaryEmail}.
2. Choose "Forgot password?".
3. Google sends a code to this email address. Enter it, then choose a password.

This email was sent automatically when your account was created.
`;
