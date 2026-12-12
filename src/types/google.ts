/** Google Directory API types */

export interface GooglePhone {
  value: string;
  /** "work", "mobile", "home", …: the sync owns only "work". */
  type: string;
}

export interface GoogleOrganization {
  title?: string;
  department?: string;
  /** The Admin console's "Type of employee". */
  description?: string;
  primary: boolean;
}

export interface GoogleExternalId {
  /** "custom" with customType "justworks_id" is the sync's; others are left alone. */
  type: string;
  customType?: string;
  value: string;
}

export interface GoogleAddress {
  type: string;
  formatted?: string;
  locality?: string;
  region?: string;
}

export interface GoogleUser {
  primaryEmail: string;
  name: {
    givenName: string;
    familyName: string;
  };
  suspended: boolean;
  /** Shown in the directory; the sync hides suspended accounts. */
  includeInGlobalAddressList?: boolean;
  orgUnitPath: string;
  aliases?: string[];
  /** "manager", "assistant", …: the sync owns only "manager". */
  relations?: { type: string; value: string }[];
  recoveryEmail?: string;
  phones?: GooglePhone[];
  organizations?: GoogleOrganization[];
  externalIds?: GoogleExternalId[];
  /** "desk" is the sync's (the Justworks office); others are left alone. */
  locations?: { type: string; area: string; buildingId?: string }[];
  /** "work" is the sync's (city and state, or country); others are left alone. */
  addresses?: GoogleAddress[];
  /** Read with projection=full; the sync owns Justworks.startDate. */
  customSchemas?: Record<string, Record<string, unknown>>;
  /** Set only when the user has a photo. */
  thumbnailPhotoUrl?: string;
}

export type CreateUserPayload = Omit<
  GoogleUser,
  "suspended" | "aliases" | "thumbnailPhotoUrl"
> & {
  password: string;
  changePasswordAtNextLogin: boolean;
};

export type UpdateUserPayload = Partial<
  Omit<GoogleUser, "primaryEmail" | "aliases" | "thumbnailPhotoUrl">
>;

export interface GoogleGroup {
  email: string;
  name: string;
  description?: string;
  id?: string;
}

export interface GoogleGroupMember {
  /** Missing for the "all users in the organization" (CUSTOMER) member. */
  email?: string;
  role: "MEMBER" | "OWNER" | "MANAGER";
  type: "USER" | "GROUP" | "CUSTOMER" | "EXTERNAL";
}
