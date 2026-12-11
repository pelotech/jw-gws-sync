/** Load and validate environment variables into a typed Config object using Zod */

import { z } from "zod";

// Keep zod 3's "Required" wording for unset vars in the startup error.
const nonEmptyString = z
  .string({
    error: (iss) => (iss.input === undefined ? "Required" : undefined),
  })
  .min(1, "must not be empty");

const configSchema = z
  .object({
    // Justworks client mode — selects which read client the orchestrator uses.
    jwClientMode: z.enum(["partner", "webapp"]).default("partner"),

    // Partner (OAuth) mode vars — validated conditionally below.
    jwClientId: z.string().default(""),
    jwClientSecret: z.string().default(""),
    jwRedirectUri: z.string().default(""),
    jwBaseUrl: z.string().default("https://public-api.justworks.com/v1"),

    // Webapp (session-cookie) mode vars — validated conditionally below.
    jwWebBaseUrl: z.string().default(""),
    jwWebCookie: z.string().default(""),
    jwWebCsrfToken: z.string().default(""),
    jwWebCompanyId: z.string().default(""),

    // Google
    googleServiceAccountJson: nonEmptyString,
    googleAdminEmail: nonEmptyString,
    googleDomain: nonEmptyString,
    googleCustomerId: nonEmptyString,

    // Sync
    emailDomain: nonEmptyString,
    syncIntervalMinutes: z.coerce.number().int().positive().default(60),
    dryRun: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    maxDeletesPerSync: z.coerce.number().int().positive().default(10),
    rateLimitDelayMs: z.coerce.number().int().nonnegative().default(100),
    defaultOrgUnitPath: z.string().default("/"),
    groupPrefix: z.string().default("justworks"),
    // "*" or a comma-separated, case-insensitive list of department names
    syncDepartments: z
      .string()
      .default("*")
      .transform((v) =>
        v.trim() === "*"
          ? ("*" as const)
          : new Set(v.split(",").map((d) => d.trim().toLowerCase())),
      ),
    syncIncludeNoDepartment: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    protectedGroup: z.string().default(""),

    // Server
    webhookSecret: nonEmptyString,
    port: z.coerce.number().int().positive().max(65535).default(8080),

    // Storage
    tokenStoragePath: z.string().default("/data/jw-tokens.json"),
    webappSessionStoragePath: z
      .string()
      .default("/data/jw-webapp-session.json"),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.jwClientMode === "partner") {
      const required: Array<keyof typeof cfg> = [
        "jwClientId",
        "jwClientSecret",
        "jwRedirectUri",
      ];
      for (const key of required) {
        if (!cfg[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `required when JW_CLIENT_MODE=partner`,
          });
        }
      }
    } else {
      // Only the base URL is required up front. Cookie / CSRF / company ID
      // can be supplied either via env seeds or via the /webapp-session admin UI.
      if (!cfg.jwWebBaseUrl) {
        ctx.addIssue({
          code: "custom",
          path: ["jwWebBaseUrl"],
          message: `required when JW_CLIENT_MODE=webapp`,
        });
      }
    }
  });

export type Config = z.infer<typeof configSchema>;

const ENV_MAP: Record<keyof z.input<typeof configSchema>, string> = {
  jwClientMode: "JW_CLIENT_MODE",
  jwClientId: "JW_CLIENT_ID",
  jwClientSecret: "JW_CLIENT_SECRET",
  jwRedirectUri: "JW_REDIRECT_URI",
  jwBaseUrl: "JW_BASE_URL",
  jwWebBaseUrl: "JW_WEB_BASE_URL",
  jwWebCookie: "JW_WEB_COOKIE",
  jwWebCsrfToken: "JW_WEB_CSRF_TOKEN",
  jwWebCompanyId: "JW_WEB_COMPANY_ID",
  googleServiceAccountJson: "GOOGLE_SERVICE_ACCOUNT_JSON",
  googleAdminEmail: "GOOGLE_ADMIN_EMAIL",
  googleDomain: "GOOGLE_DOMAIN",
  googleCustomerId: "GOOGLE_CUSTOMER_ID",
  emailDomain: "EMAIL_DOMAIN",
  syncIntervalMinutes: "SYNC_INTERVAL_MINUTES",
  dryRun: "DRY_RUN",
  maxDeletesPerSync: "MAX_DELETES_PER_SYNC",
  rateLimitDelayMs: "RATE_LIMIT_DELAY_MS",
  defaultOrgUnitPath: "DEFAULT_ORG_UNIT_PATH",
  groupPrefix: "GROUP_PREFIX",
  syncDepartments: "SYNC_DEPARTMENTS",
  syncIncludeNoDepartment: "SYNC_INCLUDE_NO_DEPARTMENT",
  protectedGroup: "PROTECTED_GROUP",
  webhookSecret: "WEBHOOK_SECRET",
  port: "PORT",
  tokenStoragePath: "TOKEN_STORAGE_PATH",
  webappSessionStoragePath: "WEBAPP_SESSION_STORAGE_PATH",
};

/** Every environment variable loadConfig reads. */
export const CONFIG_ENV_VARS: readonly string[] = Object.values(ENV_MAP);

export function loadConfig(): Config {
  const raw: Record<string, string | undefined> = {};
  for (const [key, envName] of Object.entries(ENV_MAP)) {
    const value = process.env[envName];
    if (value !== undefined && value !== "") {
      raw[key] = value;
    }
  }

  const result = configSchema.safeParse(raw);
  if (!result.success) {
    const errors = result.error.issues
      .map((i) => {
        const field = String(i.path[0]);
        const envName = ENV_MAP[field as keyof typeof ENV_MAP] ?? field;
        return `  ${envName}: ${i.message}`;
      })
      .join("\n");
    throw new Error(`Invalid configuration:\n${errors}`);
  }

  return result.data;
}
