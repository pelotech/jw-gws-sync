/** Justworks API response types */

export interface JustworksEmail {
  type: "WORK" | "PERSONAL";
  address: string;
}

export interface JustworksPhone {
  type: "WORK" | "PERSONAL" | "MOBILE";
  number: string;
}

export interface JustworksMember {
  id: string;
  given_name: string;
  family_name: string;
  preferred_name?: string;
  emails: JustworksEmail[];
  phones: JustworksPhone[];
  job_title?: string;
  department?: {
    id: string;
    name: string;
  };
  employment_status: "ACTIVE" | "TERMINATED" | "ON_LEAVE";
  /** Justworks ID of their manager (webapp mode). */
  manager_id?: string;
  /** In the directory's contractors group (webapp mode). */
  is_contractor?: boolean;
  /** An international employee, "limited access" in Justworks (webapp mode). */
  limited_access?: boolean;
  /** The rest are webapp mode only. Office name, or "Remote (work from home)" without one. */
  office?: string;
  /** Home address city, and its state (or the country, without one). */
  home_city?: string;
  home_region?: string;
  employee_id?: string;
  /** YYYY-MM-DD */
  start_date?: string;
  photo_url?: string;
  /** JUSTWORKS_*_FIELDS values by lowercased label (webapp mode). */
  justworks_fields?: Record<string, string>;
  /** YYYY-MM-DD, once a termination is scheduled. */
  last_day?: string;
}

export interface JustworksTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

export interface JustworksListResponse<T> {
  data: T[];
  pagination: {
    next_cursor?: string;
  };
}
