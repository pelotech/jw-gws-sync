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

const shape = z.object({
  // Justworks client mode — selects which read client the orchestrator uses.
  jwClientMode: z.enum(["partner", "webapp"]).default("partner"),

  // Partner (OAuth) mode vars — validated conditionally below.
  jwClientId: z.string().default(""),
  jwClientSecret: z.string().default(""),
  jwRedirectUri: z.string().default(""),
  jwBaseUrl: z.string().default("https://public-api.justworks.com/v1"),

  // Webapp (session-cookie) mode vars — validated conditionally below.
  jwWebBaseUrl: z.string().default(""),
  jwWebCompanyId: z.string().default(""),
  // Automatic sign-in (webapp mode). The TOTP secret makes it unattended.
  jwWebUsername: z.string().default(""),
  jwWebPassword: z.string().default(""),
  jwWebTotpSecret: z.string().default(""),

  // Google
  googleServiceAccountJson: nonEmptyString,
  googleAdminEmail: nonEmptyString,
  googleDomain: nonEmptyString,
  googleCustomerId: nonEmptyString,

  // Sync
  emailDomain: nonEmptyString,
  // How existing accounts follow Justworks, per field (see FieldMode).
  syncName: fieldMode("always"),
  syncJobTitle: fieldMode("always"),
  syncDepartment: fieldMode("always"),
  syncWorkPhone: fieldMode("if-empty"),
  syncRecoveryEmail: fieldMode("if-empty"),
  syncOrgUnit: fieldMode("create"),
  syncIntervalMinutes: z.coerce.number().int().positive().default(60),
  // On unless explicitly "false": nothing is written to Google by accident.
  dryRun: z
    .enum(["true", "false"])
    .default("true")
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
  webhookSecret: z.string().default(""),
  port: z.coerce.number().int().positive().max(65535).default(8080),

  // Storage
  tokenStoragePath: z.string().default("/data/jw-tokens.json"),
  webappSessionStoragePath: z.string().default("/data/jw-webapp-session.json"),
});

const configSchema = shape.superRefine((cfg, ctx) => {
  if (cfg.jwClientMode === "partner") {
    const required: Array<keyof typeof cfg> = [
      "jwClientId",
      "jwClientSecret",
      "jwRedirectUri",
      "webhookSecret",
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
    // Only the base URL is required up front: the session comes from signing
    // in or from the /webapp-session page.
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

/** Env var for a config key: jwWebCompanyId -> JW_WEB_COMPANY_ID. */
const envName = (key: string) =>
  key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase();

/** Every environment variable loadConfig reads. */
export const CONFIG_ENV_VARS: readonly string[] = Object.keys(shape.shape).map(
  envName,
);

export function loadConfig(): Config {
  const raw: Record<string, string | undefined> = {};
  for (const key of Object.keys(shape.shape)) {
    const value = process.env[envName(key)];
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

  return result.data;
}
