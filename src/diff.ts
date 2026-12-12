/** Reconciliation engine — pure functions, no side effects */

import type { GoogleUser } from "./types/google.ts";
import type {
  CanonicalMember,
  FieldMode,
  FieldModes,
  SyncAction,
  UserChanges,
} from "./types/internal.ts";
import type { JustworksMember } from "./types/justworks.ts";

/** The justworks_id stamped on a Google user by this sync, if any. */
export function justworksIdOf(user: GoogleUser): string | undefined {
  return user.externalIds?.find(
    (e) => e.type === "custom" && e.customType === "justworks_id",
  )?.value;
}

/** Google users by justworks_id; among duplicates an active account wins over a suspended one. */
export function linkedUsers(
  googleUsers: GoogleUser[],
): Map<string, GoogleUser> {
  const byId = new Map<string, GoogleUser>();
  for (const user of googleUsers) {
    const id = justworksIdOf(user);
    if (!id) continue;
    const current = byId.get(id);
    if (!current || current.suspended) byId.set(id, user);
  }
  return byId;
}

/**
 * A plain number of 11–15 digits carries a country code (a US number without
 * one is 10), so it gets the + Google needs to dial it; 00 is the dialling
 * prefix for +. Anything else (already +, 10 digits, text) is left as is.
 */
function withCountryPlus(number?: string): string | undefined {
  if (!number || !/^[\d\s().-]+$/.test(number)) return number;
  const digits = number.replace(/\D/g, "").replace(/^00/, "");
  return digits.length >= 11 && digits.length <= 15 ? `+${digits}` : number;
}

/** Normalize a JustworksMember; preferred_name, if set, is the given name. */
export function toCanonical(
  member: JustworksMember,
  email: string,
  defaultOrgUnit: string,
): CanonicalMember {
  const personal = member.emails
    .find((e) => e.type === "PERSONAL")
    ?.address.trim();
  const domain = email.slice(email.lastIndexOf("@")).toLowerCase();
  // Limited access (international) employees count as contractors.
  const contractor = Boolean(member.is_contractor || member.limited_access);
  return {
    justworksId: member.id,
    givenName: member.preferred_name?.trim() || member.given_name,
    familyName: member.family_name,
    primaryEmail: email,
    workPhone: withCountryPlus(
      member.phones.find((p) => p.type === "WORK")?.number,
    ),
    // An address on the account's own domain can't recover it.
    recoveryEmail: personal?.toLowerCase().endsWith(domain)
      ? undefined
      : personal || undefined,
    jobTitle: member.job_title,
    department: member.department?.name,
    orgUnitPath: defaultOrgUnit,
    isActive: member.employment_status === "ACTIVE",
    inContractorsGroup: contractor,
    location: member.office,
    employeeId: member.employee_id,
    startDate: member.start_date,
    photoUrl: member.photo_url,
    employeeType: contractor ? "Contractor" : "FTE",
    justworksFields:
      member.justworks_fields &&
      Object.fromEntries(
        Object.entries(member.justworks_fields).map(([label, value]) => [
          fieldNameOf(label),
          value,
        ]),
      ),
    lastDay: member.last_day,
  };
}

/** Google's field name for a Justworks label: "github username" → "githubUsername". */
export function fieldNameOf(label: string): string {
  const name = label
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w))
    .join("");
  return /^[a-z]/.test(name) ? name : `f${name}`;
}

/** Whether an update may overwrite a field whose Google value is `current`. */
const mayUpdate = (mode: FieldMode, current: string | undefined) =>
  mode === "always" || (mode === "if-empty" && !current);

/** Fields where the member differs from the Google user and its mode allows the update. */
export function computeFieldDiff(
  member: CanonicalMember,
  googleUser: GoogleUser,
  modes: FieldModes,
): UserChanges {
  const changes: UserChanges = {};
  const org = googleUser.organizations?.find((o) => o.primary);
  const phone = googleUser.phones?.find((p) => p.type === "work");
  const { givenName, familyName } = googleUser.name;

  if (member.givenName !== givenName && mayUpdate(modes.syncName, givenName)) {
    changes.givenName = member.givenName;
  }
  if (
    member.familyName !== familyName &&
    mayUpdate(modes.syncName, familyName)
  ) {
    changes.familyName = member.familyName;
  }
  if (
    member.jobTitle !== org?.title &&
    mayUpdate(modes.syncJobTitle, org?.title)
  ) {
    changes.jobTitle = member.jobTitle;
  }
  if (
    member.department !== org?.department &&
    mayUpdate(modes.syncDepartment, org?.department)
  ) {
    changes.department = member.department;
  }
  if (
    member.employeeType !== org?.description &&
    mayUpdate(modes.syncEmployeeType, org?.description)
  ) {
    changes.employeeType = member.employeeType;
  }
  if (
    member.workPhone !== phone?.value &&
    mayUpdate(modes.syncWorkPhone, phone?.value)
  ) {
    changes.workPhone = member.workPhone;
  }
  if (
    member.recoveryEmail?.toLowerCase() !==
      (googleUser.recoveryEmail || undefined)?.toLowerCase() &&
    mayUpdate(modes.syncRecoveryEmail, googleUser.recoveryEmail)
  ) {
    changes.recoveryEmail = member.recoveryEmail;
  }
  const manager = googleUser.relations?.find((r) => r.type === "manager");
  if (
    member.manager &&
    member.manager !== manager?.value.toLowerCase() &&
    mayUpdate(modes.syncManager, manager?.value)
  ) {
    changes.manager = member.manager;
  }
  // Only what Justworks says: unknown (partner mode) leaves Google's value.
  const owned = [
    [
      "location",
      googleUser.locations?.find((l) => l.type === "desk")?.area,
      modes.syncLocation,
    ],
    [
      "employeeId",
      googleUser.externalIds?.find((e) => e.type === "organization")?.value,
      modes.syncEmployeeId,
    ],
    [
      "startDate",
      googleUser.customSchemas?.Justworks?.startDate as string | undefined,
      modes.syncStartDate,
    ],
  ] as const;
  for (const [key, current, mode] of owned) {
    const value = member[key];
    if (value && value !== current && mayUpdate(mode, current)) {
      changes[key] = value;
    }
  }
  const inGoogle = googleUser.customSchemas?.Justworks ?? {};
  const fields = Object.entries(member.justworksFields ?? {}).filter(
    ([name, value]) => value !== inGoogle[name],
  );
  if (fields.length) changes.justworksFields = Object.fromEntries(fields);
  if (
    member.orgUnitPath !== googleUser.orgUnitPath &&
    mayUpdate(modes.syncOrgUnit, googleUser.orgUnitPath)
  ) {
    changes.orgUnitPath = member.orgUnitPath;
  }
  return changes;
}

/** What to do for one member given its matched Google user (if any). */
function memberAction(
  member: CanonicalMember,
  googleUser: GoogleUser | undefined,
  modes: FieldModes,
): SyncAction {
  if (!googleUser) return { type: "CREATE", member };

  const changes = computeFieldDiff(member, googleUser, modes);
  if (googleUser.suspended && member.isActive) changes.suspended = false;
  if (!justworksIdOf(googleUser)) changes.externalId = member.justworksId;

  return Object.keys(changes).length > 0
    ? {
        type: "UPDATE",
        email: googleUser.primaryEmail,
        changes,
        member,
        user: googleUser,
      }
    : { type: "NO_CHANGE", email: googleUser.primaryEmail };
}

/**
 * Reconcile members against Google users. Members match by justworks_id,
 * falling back to email. Unmatched Google users that carry a justworks_id
 * are suspended (or skipped when in the protected group); users without
 * one are not ours and are left alone.
 */
export function computeSyncActions(
  members: CanonicalMember[],
  googleUsers: GoogleUser[],
  protectedEmails: Set<string>,
  modes: FieldModes,
): SyncAction[] {
  const byJwId = linkedUsers(googleUsers);
  const byEmail = new Map<string, GoogleUser>();
  for (const user of googleUsers) {
    byEmail.set(user.primaryEmail.toLowerCase(), user);
  }

  const matched = new Set<GoogleUser>();
  const actions = members.map((member) => {
    const user =
      byJwId.get(member.justworksId) ??
      byEmail.get(member.primaryEmail.toLowerCase());
    if (user) matched.add(user);
    return memberAction(member, user, modes);
  });

  const memberIds = new Set(members.map((m) => m.justworksId));
  for (const user of googleUsers) {
    const id = justworksIdOf(user);
    // Duplicates stamped with a current member's id are left alone too.
    if (!id || user.suspended || matched.has(user) || memberIds.has(id)) {
      continue;
    }
    actions.push(suspendOrSkip(user.primaryEmail, id, protectedEmails));
  }
  return actions;
}

/** Suspend an account, unless it's an admin or in the protected group. */
export function suspendOrSkip(
  email: string,
  justworksId: string,
  protectedEmails: ReadonlySet<string>,
): SyncAction {
  return {
    type: protectedEmails.has(email.toLowerCase())
      ? "SKIP_PROTECTED"
      : "SUSPEND",
    email,
    justworksId,
  };
}
