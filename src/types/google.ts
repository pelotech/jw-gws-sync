/** Google Directory API types */

export interface GooglePhone {
  value: string;
  /** "work", "mobile", "home", …: the sync owns only "work". */
  type: string;
}

export interface GoogleOrganization {
  title?: string;
  department?: string;
  primary: boolean;
}

export interface GoogleExternalId {
  /** "custom" with customType "justworks_id" is the sync's; others are left alone. */
  type: string;
  customType?: string;
  value: string;
}

export interface GoogleUser {
  primaryEmail: string;
  name: {
    givenName: string;
    familyName: string;
  };
  suspended: boolean;
  orgUnitPath: string;
  aliases?: string[];
  recoveryEmail?: string;
  phones?: GooglePhone[];
  organizations?: GoogleOrganization[];
  externalIds?: GoogleExternalId[];
}

export interface CreateUserPayload {
  primaryEmail: string;
  name: {
    givenName: string;
    familyName: string;
  };
  password: string;
  changePasswordAtNextLogin: boolean;
  orgUnitPath: string;
  recoveryEmail?: string;
  phones?: GooglePhone[];
  organizations?: GoogleOrganization[];
  externalIds?: GoogleExternalId[];
}

export interface UpdateUserPayload {
  name?: {
    givenName: string;
    familyName: string;
  };
  phones?: GooglePhone[];
  organizations?: GoogleOrganization[];
  orgUnitPath?: string;
  recoveryEmail?: string;
  suspended?: boolean;
  externalIds?: GoogleExternalId[];
}

export interface GoogleGroup {
  email: string;
  name: string;
  description?: string;
  id?: string;
}

export interface GoogleGroupMember {
  email: string;
  role: "MEMBER" | "OWNER" | "MANAGER";
  type: "USER";
}
