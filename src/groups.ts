/** Department-based Google Groups management */

import type { GoogleWorkspaceClient } from "./clients/google.ts";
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
   * that no longer exist are left as they are.
   */
  async syncGroups(
    members: CanonicalMember[],
    dryRun: boolean,
  ): Promise<GroupSyncResult> {
    // Admins stay in any group they were put in.
    const admins = new Set(
      this.config.googleAdminEmail.map((e) => e.toLowerCase()),
    );
    const result: GroupSyncResult = {
      groupsCreated: [],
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
    const managedGroups = new Map<string, string>(); // email -> name
    for (const group of allGroups) {
      if (group.description?.includes(MANAGED_TAG)) {
        managedGroups.set(group.email.toLowerCase(), group.name);
      }
    }

    for (const [department, expectedEmails] of deptMembers) {
      const groupEmail = GroupManager.groupEmail(
        this.config.groupPrefix,
        department,
        this.config.googleDomain,
      );
      const groupName = GroupManager.groupDisplayName(
        this.config.groupPrefix,
        department,
      );

      try {
        const exists = managedGroups.has(groupEmail.toLowerCase());
        if (!exists) {
          if (dryRun) {
            this.logger.info("[DRY RUN] Would create group", {
              groupEmail,
              groupName,
            });
          } else {
            await this.gws.createGroup({
              email: groupEmail,
              name: groupName,
              description: `${department} department group. ${MANAGED_TAG}.`,
            });
            this.logger.info("Created group", { groupEmail, groupName });
          }
          result.groupsCreated.push(groupEmail);
        }

        const currentMembers = new Set(
          exists
            ? (await this.gws.listGroupMembers(groupEmail)).map((m) =>
                m.email.toLowerCase(),
              )
            : [],
        );

        for (const email of expectedEmails) {
          if (!currentMembers.has(email)) {
            if (dryRun) {
              this.logger.info("[DRY RUN] Would add member to group", {
                groupEmail,
                email,
              });
              result.membersAdded++;
            } else if (
              await this.attempt(result, groupEmail, email, () =>
                this.gws.addGroupMember(groupEmail, email),
              )
            ) {
              this.logger.info("Added member to group", { groupEmail, email });
              result.membersAdded++;
            }
          }
        }

        for (const email of currentMembers) {
          if (!expectedEmails.has(email) && !admins.has(email.toLowerCase())) {
            if (dryRun) {
              this.logger.info("[DRY RUN] Would remove member from group", {
                groupEmail,
                email,
              });
              result.membersRemoved++;
            } else if (
              await this.attempt(result, groupEmail, email, () =>
                this.gws.removeGroupMember(groupEmail, email),
              )
            ) {
              this.logger.info("Removed member from group", {
                groupEmail,
                email,
              });
              result.membersRemoved++;
            }
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result.errors.push(`Error syncing group ${groupEmail}: ${message}`);
        this.logger.error("Error syncing group", {
          groupEmail,
          error: message,
        });
      }
    }

    return result;
  }

  /** One membership change; a failure is recorded and the department's other changes go on. */
  private async attempt(
    result: GroupSyncResult,
    groupEmail: string,
    email: string,
    change: () => Promise<void>,
  ): Promise<boolean> {
    try {
      await change();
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
