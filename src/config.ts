/** Load and validate environment variables into a typed Config object using Zod */

import { z } from "zod";
import type { FieldMode } from "./types/internal.ts";

// Keep zod 3's "Required" wording for unset vars in the startup error.
const nonEmptyString = z
  .string({
    error: (iss) => (iss.input === undefined ? "Required" : undefined),
  })
  .min(1, "must not be empty");

const fieldMode = (fallback: FieldMode) =>
  z.enum(["always", "if-empty", "create"]).default(fallback);

/** A comma-separated list of labels, as typed. */
const labels = z
  .string()
  .default("")
  .transform((v) =>
    v
      .split(",")
      .map((l) => l.trim())
      .filter(Boolean),
  );

/** Every setting, for loading, the admin page and the generated docs. */
export const configShape = z.object({
  jwClientMode: z
    .enum(["partner", "webapp"])
    .default("partner")
    .describe(
      "Justworks client: `partner` (OAuth Partner API) or `webapp` (signs in like a person; see operations.md)",
    ),

  // Partner mode
  jwClientId: z
    .string()
    .default("")
    .describe("Required in partner mode: Justworks OAuth client ID"),
  jwClientSecret: z.string().default("").meta({
    description: "Required in partner mode: Justworks OAuth client secret",
    secret: true,
  }),
  jwRedirectUri: z
    .string()
    .default("")
    .describe(
      "Required in partner mode: OAuth callback URL, matching the app's redirect URI and the ingress host (`https://<host>/oauth/callback`)",
    ),
  jwBaseUrl: z
    .string()
    .default("https://public-api.justworks.com/v1")
    .describe("Partner API base URL; override for staging"),
  webhookSecret: z.string().default("").meta({
    description:
      "Required in partner mode: HMAC-SHA256 secret shared with Justworks for webhook signatures",
    secret: true,
  }),

  // Webapp mode
  jwWebBaseUrl: z
    .string()
    .default("https://api.payroll.justworks.com")
    .describe("Webapp mode: the Justworks web app's API"),
  jwWebUsername: z
    .string()
    .default("")
    .describe(
      "Webapp mode (required): Justworks username the service signs in as",
    ),
  jwWebPassword: z.string().default("").meta({
    description: "Webapp mode (required, secret): its password",
    secret: true,
  }),
  jwWebTotpSecret: z.string().default("").meta({
    description:
      "Webapp mode (secret, optional): its Google Authenticator setup key; makes sign-in unattended, otherwise an admin enters the code on the admin page",
    secret: true,
  }),
  jwWebCompanyId: z
    .string()
    .default("")
    .describe(
      "Webapp mode: company ID, needed only when the account sees several companies",
    ),

  // Google
  googleServiceAccountJson: nonEmptyString.meta({
    description: "Service account key JSON (secret)",
    secret: true,
  }),
  googleAdminEmail: nonEmptyString
    .transform((v) =>
      v
        .split(",")
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    )
    .pipe(z.array(z.string()).min(1, "must not be empty"))
    .describe(
      "Comma-separated Workspace admins: the service acts as the first through domain-wide delegation; none of them is ever suspended or removed from a group",
    ),
  googleDomain: nonEmptyString.describe(
    "Primary Workspace domain, e.g. `example.com`",
  ),
  googleCustomerId: nonEmptyString.describe(
    "Workspace customer ID (Admin console → Account settings), or `my_customer`",
  ),

  // Sync
  emailDomain: z
    .string()
    .default("")
    .describe("Domain for new users' addresses; defaults to `GOOGLE_DOMAIN`"),
  dryRun: z
    .stringbool()
    .default(true)
    .describe(
      "Log planned changes without writing to Google; set `false` to go live",
    ),
  syncIntervalMinutes: z.coerce
    .number()
    .int()
    .positive()
    .default(60)
    .describe("Minutes between scheduled full syncs"),
  maxDeletesPerSync: z.coerce
    .number()
    .int()
    .positive()
    .default(1)
    .describe(
      "Circuit breaker: more planned suspensions than this stops the whole sync and emails the admins; more last-day notices due at once than this sends none. Raise it for one deploy to let a real batch of leavers through",
    ),
  syncDepartments: z
    .string()
    .default("*")
    .transform((v) =>
      v.trim() === "*"
        ? ("*" as const)
        : new Set(v.split(",").map((d) => d.trim().toLowerCase())),
    )
    .describe(
      "Comma-separated, case-insensitive departments to sync; `*` = all",
    ),
  syncIncludeNoDepartment: z
    .stringbool()
    .default(true)
    .describe("With a department list, also sync members without a department"),
  defaultOrgUnitPath: z
    .string()
    .default("/")
    .describe("Org unit for new users"),
  allStaffGroup: z
    .string()
    .trim()
    .toLowerCase()
    .default("")
    .describe(
      "Group every synced person is added to, e.g. `everyone`; a name without @ is on GOOGLE_DOMAIN; unset for none. Only adds: members not linked to Justworks are never removed",
    ),
  contractorsGroup: z
    .string()
    .trim()
    .toLowerCase()
    .default("")
    .describe(
      "Group synced contractors and limited access (international) employees are added to (webapp mode), e.g. `contractors`; a name without @ is on GOOGLE_DOMAIN; unset for none. Only adds, like ALL_STAFF_GROUP",
    ),
  groupPrefix: z
    .string()
    .default("justworks")
    .describe(
      "Prefix of the managed department groups (`justworks-engineering@`)",
    ),
  justworksPrivateFields: labels.describe(
    "Comma-separated labels of Justworks fields to copy into Google's Justworks custom fields, seen by admins and the person (webapp mode): an employee's custom field (Additional personal information), or a contractor's note with the same title",
  ),
  justworksPublicFields: labels.describe(
    "Like JUSTWORKS_PRIVATE_FIELDS, but everyone in the domain can see them; e.g. `github username`",
  ),
  contractorEmailNote: z
    .string()
    .trim()
    .default("work-email")
    .describe(
      "Title of the Justworks note holding a contractor's work email (webapp mode); contractors without it aren't synced",
    ),
  protectedGroup: z
    .string()
    .trim()
    .toLowerCase()
    .default("")
    .describe(
      "Google Group whose members are never suspended, e.g. `admins`; a name without @ is on GOOGLE_DOMAIN",
    ),
  adminEmails: z
    .string()
    .default("errors,changes")
    .transform((v) =>
      v
        .toLowerCase()
        .split(",")
        .map((x) => x.trim()),
    )
    .pipe(z.array(z.enum(["errors", "changes", "none"])))
    .transform((v) => new Set(v.filter((x) => x !== "none")))
    .describe(
      "What a sync emails the sender (WELCOME_EMAIL_FROM or the first admin) and every GOOGLE_ADMIN_EMAIL, also in a dry run: `errors`, `changes` (who changed, which fields), both, or `none`. Each is sent again only when it changes",
    ),
  lastDayNoticeDays: z.coerce
    .number()
    .int()
    .min(0)
    .default(5)
    .describe(
      "Days before someone's last day that their manager gets a generic notice (webapp mode); sent at once if the last day is set later than that; 0 turns it off",
    ),
  welcomeEmailEnabled: z
    .stringbool()
    .default(true)
    .describe(
      "Email new accounts their sign-in steps, again on their start date, and offer resending on the admin page",
    ),
  welcomeEmailFrom: z
    .string()
    .trim()
    .toLowerCase()
    .default("")
    .describe(
      "Workspace user that sends new accounts their sign-in steps; empty uses the first GOOGLE_ADMIN_EMAIL (needs the gmail.send scope)",
    ),
  syncName: fieldMode("always").describe(
    "First and last name of existing accounts (see Field settings)",
  ),
  syncJobTitle: fieldMode("always").describe("Job title of existing accounts"),
  syncDepartment: fieldMode("always").describe(
    "Department of existing accounts (groups follow Justworks regardless)",
  ),
  syncWorkPhone: fieldMode("if-empty").describe(
    "Work phone of existing accounts",
  ),
  syncRecoveryEmail: fieldMode("if-empty").describe(
    "Recovery email of existing accounts",
  ),
  syncOrgUnit: fieldMode("create").describe("Org unit of existing accounts"),
  syncManager: fieldMode("always").describe(
    "Manager of existing accounts (webapp mode); a manager outside the sync is left as it is",
  ),
  syncEmployeeType: fieldMode("always").describe(
    "Type of employee of existing accounts: Contractor for Justworks contractors and limited access employees, FTE for everyone else",
  ),
  syncLocation: fieldMode("always").describe(
    "Building ID of existing accounts: the Justworks office, or `Remote (work from home)` without one (webapp mode)",
  ),
  syncWorkAddress: fieldMode("always").describe(
    "Work address of existing accounts: the Justworks home city, and state or country (webapp mode)",
  ),
  syncEmployeeId: fieldMode("always").describe(
    "Employee ID of existing accounts, from Justworks (webapp mode)",
  ),
  syncStartDate: fieldMode("always").describe(
    "Start date of existing accounts, in the Justworks custom field; needs the `admin.directory.userschema` scope (webapp mode)",
  ),
  syncPhoto: z
    .stringbool()
    .default(true)
    .describe(
      "Copy the Justworks profile photo to accounts without a Google photo (webapp mode)",
    ),

  // Server
  port: z.coerce
    .number()
    .int()
    .positive()
    .max(65535)
    .default(8080)
    .describe("HTTP port"),
  dataDir: z
    .string()
    .default("/data")
    .describe(
      "Directory for stored OAuth tokens, the Justworks session, the sync history and the notices sent",
    ),
  adminUsername: z
    .string()
    .default("admin")
    .describe("Username for the admin page"),
  adminPassword: z.string().default("").meta({
    description:
      "Admin page password (secret); unset leaves the page open, for local runs only",
    secret: true,
  }),
});

const REQUIRED_BY_MODE = {
  partner: ["jwClientId", "jwClientSecret", "jwRedirectUri", "webhookSecret"],
  // Signing in is the only way to get a session.
  webapp: ["jwWebUsername", "jwWebPassword"],
} as const;

const configSchema = configShape.superRefine((cfg, ctx) => {
  const publicLabels = new Set(
    cfg.justworksPublicFields.map((l) => l.toLowerCase()),
  );
  const both = cfg.justworksPrivateFields.filter((l) =>
    publicLabels.has(l.toLowerCase()),
  );
  if (both.length) {
    ctx.addIssue({
      code: "custom",
      path: ["justworksPrivateFields"],
      message: `also in JUSTWORKS_PUBLIC_FIELDS: ${both.join(", ")}`,
    });
  }
  for (const key of REQUIRED_BY_MODE[cfg.jwClientMode]) {
    if (!cfg[key]) {
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: `required when JW_CLIENT_MODE=${cfg.jwClientMode}`,
      });
    }
  }
});

export type Config = z.infer<typeof configSchema>;

/** Env var for a config key: jwWebCompanyId -> JW_WEB_COMPANY_ID. */
export const envName = (key: string) =>
  key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase();

/** Settings marked `secret: true`: shown on the admin page only as set or not set. */
export const SECRET_KEYS: ReadonlySet<string> = new Set(
  Object.entries(configShape.shape)
    .filter(([, field]) => z.globalRegistry.get(field)?.secret === true)
    .map(([key]) => key),
);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const raw: Record<string, string | undefined> = {};
  for (const key of Object.keys(configShape.shape)) {
    const value = env[envName(key)];
    if (value !== undefined && value !== "") {
      raw[key] = value;
    }
  }

  const result = configSchema.safeParse(raw);
  if (!result.success) {
    const errors = result.error.issues
      .map((i) => {
        return `  ${envName(String(i.path[0]))}: ${i.message}`;
      })
      .join("\n");
    throw new Error(`Invalid configuration:\n${errors}`);
  }

  const c = result.data;
  const group = (v: string) =>
    v && !v.includes("@") ? `${v}@${c.googleDomain.toLowerCase()}` : v;
  return {
    ...c,
    emailDomain: c.emailDomain || c.googleDomain,
    allStaffGroup: group(c.allStaffGroup),
    contractorsGroup: group(c.contractorsGroup),
    protectedGroup: group(c.protectedGroup),
  };
}
