/** Email resolution for Justworks members */

import type { GoogleWorkspaceClient } from "./clients/google.ts";
import type { Logger } from "./logger.ts";
import type { JustworksMember } from "./types/justworks.ts";

/** The member's Justworks work email, lowercased, if it's on the domain. */
export function workEmailOn(
  member: JustworksMember,
  domain: string,
): string | undefined {
  const suffix = `@${domain.toLowerCase()}`;
  return member.emails
    .find((e) => e.type === "WORK" && e.address.toLowerCase().endsWith(suffix))
    ?.address.toLowerCase();
}

export class EmailGenerator {
  private batchCache: Set<string> = new Set();

  private domain: string;
  private gws: GoogleWorkspaceClient;
  private logger: Logger;

  constructor(domain: string, gws: GoogleWorkspaceClient, logger: Logger) {
    this.domain = domain;
    this.gws = gws;
    this.logger = logger;
  }

  /** Reset cache between sync runs. */
  resetBatchCache(): void {
    this.batchCache.clear();
  }

  /**
   * Normalize a name part for email generation.
   * Lowercase, strip diacritics, replace spaces/hyphens with dots,
   * remove non-alphanumeric chars (except dots).
   */
  static normalize(name: string): string {
    return name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") // strip diacritics
      .toLowerCase()
      .replace(/[\s-]+/g, ".") // spaces/hyphens → dots
      .replace(/[^a-z0-9.]/g, "") // remove non-alphanumeric except dots
      .replace(/\.{2,}/g, ".") // collapse multiple dots
      .replace(/^\.+|\.+$/g, ""); // trim leading/trailing dots
  }

  /**
   * Resolve the primary email for a Justworks member.
   *
   * A work email on our domain wins. Otherwise the first free candidate (see
   * candidates()), checked against Google and this batch, is used and remembered.
   */
  async resolveEmail(member: JustworksMember): Promise<string> {
    const email = workEmailOn(member, this.domain);
    if (email) {
      this.batchCache.add(email);
      this.logger.info("Using existing work email", {
        memberId: member.id,
        email,
      });
      return email;
    }

    const first = EmailGenerator.normalize(member.given_name);
    const last = EmailGenerator.normalize(member.family_name);
    for (const email of this.candidates(first, last, member.preferred_name)) {
      if (!(await this.isConflict(email))) {
        this.batchCache.add(email);
        this.logger.info("Resolved email from name", {
          memberId: member.id,
          email,
        });
        return email;
      }
    }
    throw new Error(
      `Unable to resolve unique email for member ${member.id} : every candidate address is taken`,
    );
  }

  /** first.last, then first.m.last per middle initial in preferred_name, then first.last2 to 100. */
  private *candidates(
    first: string,
    last: string,
    preferredName?: string,
  ): Generator<string> {
    yield `${first}.${last}@${this.domain}`;
    // A middle initial: a one-letter part between the first and last.
    for (const part of preferredName?.trim().split(/\s+/).slice(1, -1) ?? []) {
      const initial = part.replace(/\./g, "").toLowerCase();
      if (initial.length === 1)
        yield `${first}.${initial}.${last}@${this.domain}`;
    }
    for (let n = 2; n <= 100; n++) yield `${first}.${last}${n}@${this.domain}`;
  }

  /** Check if an email conflicts with existing Google users or batch cache. */
  private async isConflict(email: string): Promise<boolean> {
    if (this.batchCache.has(email)) {
      return true;
    }
    const existing = await this.gws.getUser(email);
    return existing !== null;
  }
}
