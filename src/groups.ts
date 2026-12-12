/** Department-based Google Groups management */

import type { GoogleWorkspaceClient } from "./clients/google.ts";
import { HttpError, retryPolicy } from "./clients/http.ts";
import type { Config } from "./config.ts";
import type { Logger } from "./logger.ts";
import type { CanonicalMember, GroupSyncResult } from "./types/internal.ts";

const MANAGED_TAG = "Managed by jw-gws-sync";

export class GroupManager {
  private gws: GoogleWorkspaceClient;
  private config: Config;
  private logger: Logger;

  constructor(gws: GoogleWorkspaceClient, config: Config, logger: Logger) {
    this.gws = gws;
    this.config = config;
    this.logger = logger;
  }

  /**
   * Generate group email from department name.
   * Normalize: lowercase, replace spaces with hyphens, remove special chars.
   * Result: {prefix}-{normalized}@{domain}
   */
  static groupEmail(
    prefix: string,
    department: string,
    domain: string,
  ): string {
    const normalized = department
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-]/g, "")
      .replace(/-{2,}/g, "-")
      .replace(/^-+|-+$/g, "");
    return `${prefix}-${normalized}@${domain}`;
  }

  /**
   * Generate group display name.
   * Result: "{Prefix} {Department}"
   */
  static groupDisplayName(prefix: string, department: string): string {
    const capitalizedPrefix = prefix.charAt(0).toUpperCase() + prefix.slice(1);
    return `${capitalizedPrefix} ${department}`;
  }

  /**
   * Make each department's managed group hold exactly that department's
   * members. Pass every in-scope member: anyone not passed is removed,
   * including people added to a managed group by hand. Groups of departments
   * that no longer exist are left as they are. The all-staff and contractors
   * groups only add, and remove only accounts in `removable`.
   */
  async syncGroups(
    members: CanonicalMember[],
    /** Linked accounts the all-staff and contractors groups may remove. */
    removable: ReadonlySet<string>,
  ): Promise<GroupSyncResult> {
    // Admins stay in any group they were put in.
    const admins = new Set(this.config.googleAdminEmail);
    const result: GroupSyncResult = {
      groupsCreated: 0,
      membersAdded: 0,
      membersRemoved: 0,
      errors: [],
    };

    const deptMembers = new Map<string, Set<string>>();
    for (const member of members) {
      if (!member.department) continue;
      let emails = deptMembers.get(member.department);
      if (!emails) {
        emails = new Set();
        deptMembers.set(member.department, emails);
      }
      emails.add(member.primaryEmail.toLowerCase());
    }

    const allGroups = await this.gws.listGroups();
    const managedGroups = new Set<string>();
    const handMade = new Set<string>();
    for (const group of allGroups) {
      (group.description?.includes(MANAGED_TAG) ? managedGroups : handMade).add(
        group.email.toLowerCase(),
      );
    }

    for (const [department, expected] of deptMembers) {
      const email = GroupManager.groupEmail(
        this.config.groupPrefix,
        department,
        this.config.googleDomain,
      );
      // Never take over a group someone made: say how to hand it over instead.
      if (handMade.has(email.toLowerCase())) {
        const error = `Group ${email} exists but wasn't made by the sync, so it's left alone. To let the sync manage it, add "${MANAGED_TAG}" to its description.`;
        result.errors.push(error);
        this.logger.error("Department group not managed", {
          groupEmail: email,
        });
        continue;
      }
      await this.syncGroup(result, {
        email,
        name: GroupManager.groupDisplayName(
          this.config.groupPrefix,
          department,
        ),
        description: `${department} department group. ${MANAGED_TAG}.`,
        exists: managedGroups.has(email.toLowerCase()),
        expected,
        mayRemove: (m) => !admins.has(m),
      });
    }

    // Adds, and removes only linked leavers or people who don't belong:
    // members not linked to Justworks (service accounts, people outside it),
    // protected people and admins stay.
    const extra = [
      [this.config.allStaffGroup, "Everyone synced from Justworks", members],
      // Only the webapp client knows who's a contractor.
      [
        this.config.jwClientMode === "webapp"
          ? this.config.contractorsGroup
          : "",
        "Contractors synced from Justworks",
        members.filter((m) => m.inContractorsGroup),
      ],
    ] as const;
    for (const [email, description, people] of extra) {
      if (!email) continue;
      const expected = new Set(people.map((m) => m.primaryEmail.toLowerCase()));
      const exists = allGroups.some((g) => g.email.toLowerCase() === email);
      if (!exists && expected.size === 0) continue;
      await this.syncGroup(result, {
        email,
        name: email.split("@")[0],
        description: `${description}. ${MANAGED_TAG}.`,
        exists,
        expected,
        mayRemove: (m) => removable.has(m) && !admins.has(m),
      });
    }

    return result;
  }

  /** Create the group if needed, add who's missing, remove who mayRemove allows. */
  private async syncGroup(
    result: GroupSyncResult,
    group: {
      email: string;
      name: string;
      description: string;
      exists: boolean;
      expected: Set<string>;
      mayRemove: (email: string) => boolean;
    },
  ): Promise<void> {
    const { email: groupEmail, name: groupName, exists, expected } = group;
    try {
      if (!exists) {
        if (this.config.dryRun) {
          this.logger.info("[DRY RUN] Would create group", {
            groupEmail,
            groupName,
          });
        } else {
          await this.gws.createGroup({
            email: groupEmail,
            name: groupName,
            description: group.description,
          });
          this.logger.info("Created group", { groupEmail, groupName });
          await this.waitUntilFound(groupEmail);
        }
        result.groupsCreated++;
      }
      const current = new Set(
        exists
          ? // A member without an email ("all users in the organization") is left alone.
            (await this.gws.listGroupMembers(groupEmail)).flatMap((m) =>
              m.email ? [m.email.toLowerCase()] : [],
            )
          : [],
      );
      for (const email of expected) {
        if (
          !current.has(email) &&
          (await this.change(result, "add", groupEmail, email))
        ) {
          result.membersAdded++;
        }
      }
      for (const email of current) {
        if (
          !expected.has(email) &&
          group.mayRemove(email) &&
          (await this.change(result, "remove", groupEmail, email))
        ) {
          result.membersRemoved++;
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push(`Error syncing group ${groupEmail}: ${message}`);
      this.logger.error("Error syncing group", { groupEmail, error: message });
    }
  }

  /**
   * Google answers 404 for a new group's members for a few seconds after
   * creating it. Wait up to about a minute; if it's still not found, the adds
   * fail and the next sync makes them.
   */
  private async waitUntilFound(groupEmail: string): Promise<void> {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        await this.gws.listGroupMembers(groupEmail);
        return;
      } catch (err) {
        if (!(err instanceof HttpError && err.status === 404)) throw err;
        await new Promise((resolve) =>
          setTimeout(resolve, retryPolicy.baseDelayMs * 2 ** attempt),
        );
      }
    }
  }

  /**
   * One membership change, only logged in a dry run. A failure is recorded and
   * the department's other changes go on.
   */
  private async change(
    result: GroupSyncResult,
    kind: "add" | "remove",
    groupEmail: string,
    email: string,
  ): Promise<boolean> {
    const what = kind === "add" ? "member to group" : "member from group";
    if (this.config.dryRun) {
      this.logger.info(`[DRY RUN] Would ${kind} ${what}`, {
        groupEmail,
        email,
      });
      return true;
    }
    try {
      await (kind === "add"
        ? this.gws.addGroupMember(groupEmail, email)
        : this.gws.removeGroupMember(groupEmail, email));
      this.logger.info(`${kind === "add" ? "Added" : "Removed"} ${what}`, {
        groupEmail,
        email,
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push(`Error syncing ${email} in ${groupEmail}: ${message}`);
      this.logger.error("Error syncing group member", {
        groupEmail,
        email,
        error: message,
      });
      return false;
    }
  }
}
