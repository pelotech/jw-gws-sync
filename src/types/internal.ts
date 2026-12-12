import type { Config } from "../config.ts";
import type { GoogleUser } from "./google.ts";
/** Internal canonical types for sync operations */

export interface CanonicalMember {
  justworksId: string;
  givenName: string;
  familyName: string;
  primaryEmail: string;
  workPhone?: string;
  /** Justworks personal email, unless it is on the member's own domain. */
  recoveryEmail?: string;
  jobTitle?: string;
  department?: string;
  /** The manager's Google address; unset when unknown, which leaves Google's as it is. */
  manager?: string;
  /** The office (Building ID); unset when Justworks doesn't say, which leaves Google's as it is. */
  location?: string;
  /** Home city, and state or country; unset leaves Google's as it is. */
  workAddress?: { locality: string; region?: string; formatted: string };
  employeeId?: string;
  /** YYYY-MM-DD */
  startDate?: string;
  photoUrl?: string;
  /** JUSTWORKS_*_FIELDS values by Google field name (githubUsername). */
  justworksFields?: Record<string, string>;
  /** Google's "Type of employee": Contractor or FTE. */
  employeeType?: string;
  /** YYYY-MM-DD, once a termination is scheduled. */
  lastDay?: string;
  /** A contractor or a limited access employee: goes in CONTRACTORS_GROUP. */
  inContractorsGroup?: boolean;
  orgUnitPath: string;
  /** ACTIVE in Justworks; on-leave members are synced but not unsuspended. */
  isActive: boolean;
}

/** Fields that differ from Google. A key that is present with an undefined value clears that field. */
export type UserChanges = Partial<
  Pick<
    CanonicalMember,
    | "givenName"
    | "familyName"
    | "jobTitle"
    | "department"
    | "workPhone"
    | "recoveryEmail"
    | "orgUnitPath"
    | "manager"
    | "location"
    | "employeeId"
    | "startDate"
    | "employeeType"
  >
> & {
  suspended?: false;
  externalId?: string;
  justworksFields?: Record<string, string>;
  workAddress?: CanonicalMember["workAddress"];
};

/**
 * How an existing Google account's field follows Justworks: always, only
 * while blank in Google, or only when the sync creates the account.
 */
export type FieldMode = "always" | "if-empty" | "create";

/** The SYNC_<FIELD> settings: who owns each field. */
export type FieldModes = Pick<
  Config,
  | "syncName"
  | "syncJobTitle"
  | "syncDepartment"
  | "syncWorkPhone"
  | "syncRecoveryEmail"
  | "syncOrgUnit"
  | "syncManager"
  | "syncLocation"
  | "syncWorkAddress"
  | "syncEmployeeType"
  | "syncEmployeeId"
  | "syncStartDate"
>;

export type SyncAction =
  | { type: "CREATE"; member: CanonicalMember }
  | {
      type: "UPDATE";
      email: string;
      changes: UserChanges;
      member: CanonicalMember;
      /** The Google user as it is now: entries the sync doesn't own are kept from it. */
      user: GoogleUser;
    }
  | { type: "SUSPEND"; email: string; justworksId: string }
  | {
      type: "SKIP_PROTECTED";
      email: string;
      justworksId: string;
    }
  | { type: "NO_CHANGE"; email: string };

export interface SyncError {
  /** Absent when the whole run failed rather than one action. */
  action?: SyncAction;
  error: string;
}

export interface SyncResult {
  /** Applied (planned, in a dry run); failed ones are in `errors`. */
  actions: SyncAction[];
  /** First-day and last-day emails sent (planned, in a dry run), by whom they're about. */
  notices?: { type: NoticeType; email: string }[];
  errors: SyncError[];
  summary: {
    created: number;
    updated: number;
    suspended: number;
    skipped: number;
    unchanged: number;
    errored: number;
  };
  dryRun: boolean;
  /** What the run saw and did, for the admin page; absent if it failed before reading. */
  counts?: SyncCounts;
}

export interface SyncCounts {
  justworksFetched: number;
  justworksInScope: number;
  googleUsers: number;
  /** Google users carrying a Justworks ID. */
  googleLinked: number;
  groupsCreated: number;
  groupMembersAdded: number;
  groupMembersRemoved: number;
}

export interface GroupSyncResult {
  groupsCreated: number;
  membersAdded: number;
  membersRemoved: number;
  errors: string[];
}

export type NoticeType = "FIRST_DAY_EMAIL" | "LAST_DAY_NOTICE";
