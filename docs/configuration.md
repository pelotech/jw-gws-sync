# Configuration reference

All configuration is provided via environment variables. They are loaded and
validated at startup by a Zod schema (`src/config.ts`). Missing required
variables cause the service to exit with a clear error listing every problem.

Set them via the Kubernetes Secret (`jw-gws-sync-secrets`) or the chart's
`values.yaml` → `env:` map.

## Justworks client mode

`JW_CLIENT_MODE` selects which Justworks read client the service uses. It
defaults to `partner` (OAuth Partner API). Set it to `webapp` to run in bridge
mode against the internal webapp API while Partner credentials are pending — see
`operations.md` for the runbook.

| Variable         | Values                | Default   | Purpose                                             |
| ---------------- | --------------------- | --------- | --------------------------------------------------- |
| `JW_CLIENT_MODE` | `partner` \| `webapp` | `partner` | Which Justworks implementation handles member reads |

## Required (partner mode)

| Variable                      | Purpose                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `JW_CLIENT_ID`                | Justworks OAuth client ID                                                                                                      |
| `JW_CLIENT_SECRET`            | Justworks OAuth client secret                                                                                                  |
| `JW_REDIRECT_URI`             | OAuth callback URL — must match the app's redirect URI and the ingress host, e.g. `https://jw-sync.example.com/oauth/callback` |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Full service-account key JSON (including newlines)                                                                             |
| `GOOGLE_ADMIN_EMAIL`          | Workspace admin the service impersonates via domain-wide delegation                                                            |
| `GOOGLE_DOMAIN`               | Primary Workspace domain (e.g. `example.com`)                                                                                  |
| `GOOGLE_CUSTOMER_ID`          | Workspace customer ID (found in Admin console → Account settings)                                                              |
| `EMAIL_DOMAIN`                | Domain used when generating emails for new users (usually equal to `GOOGLE_DOMAIN`)                                            |
| `WEBHOOK_SECRET`              | HMAC-SHA256 secret shared with Justworks for webhook signature verification (partner mode only)                                |

## Required (webapp mode)

All Google/email vars above remain required. The JW OAuth vars and
`WEBHOOK_SECRET` are not used in this mode.

| Variable          | Purpose                                                    |
| ----------------- | ---------------------------------------------------------- |
| `JW_WEB_BASE_URL` | Webapp API base (e.g. `https://api.payroll.justworks.com`) |

## Sign-in (webapp mode)

The service signs in to Justworks itself; see `operations.md` → "Signing in".
All three are secrets.

| Variable             | Purpose                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `JW_WEB_USERNAME`    | Justworks username of the account the service signs in as                                                                         |
| `JW_WEB_PASSWORD`    | Its password                                                                                                                      |
| `JW_WEB_TOTP_SECRET` | Optional: its Google Authenticator setup key. Makes sign-in unattended; without it, an admin enters the code on `/webapp-session` |

## Company (webapp mode)

| Variable            | Purpose                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| `JW_WEB_COMPANY_ID` | Active company ID (`X-Active-Company-Id`); with sign-in, needed only when the account sees several companies |

A session can also be pasted on `/webapp-session`; see `operations.md` → "Bridge mode".

## Optional (with defaults)

| Variable                      | Default                               | Purpose                                                                         |
| ----------------------------- | ------------------------------------- | ------------------------------------------------------------------------------- |
| `JW_BASE_URL`                 | `https://public-api.justworks.com/v1` | Justworks API base URL; override for staging                                    |
| `SYNC_INTERVAL_MINUTES`       | `60`                                  | How often the scheduled full sync runs                                          |
| `DRY_RUN`                     | `true`                                | Log planned changes without writing to Google; set `"false"` to go live         |
| `MAX_DELETES_PER_SYNC`        | `10`                                  | Circuit breaker: if planned suspensions exceed this, abort without writing      |
| `RATE_LIMIT_DELAY_MS`         | `100`                                 | Delay between Google API calls to stay under quotas                             |
| `DEFAULT_ORG_UNIT_PATH`       | `/`                                   | Default OU path for newly created Google users                                  |
| `GROUP_PREFIX`                | `justworks`                           | Prefix for auto-managed department Google Groups (e.g. `justworks-engineering`) |
| `SYNC_DEPARTMENTS`            | `*`                                   | Comma-separated, case-insensitive allowlist of departments to sync; `*` = all   |
| `SYNC_INCLUDE_NO_DEPARTMENT`  | `true`                                | When a department allowlist is set, also include members who have no department |
| `SYNC_NAME`                   | `always`                              | First and last name of existing accounts (see "Field settings" below)           |
| `SYNC_JOB_TITLE`              | `always`                              | Job title of existing accounts                                                  |
| `SYNC_DEPARTMENT`             | `always`                              | Department of existing accounts (department groups follow Justworks regardless) |
| `SYNC_WORK_PHONE`             | `if-empty`                            | Work phone of existing accounts                                                 |
| `SYNC_RECOVERY_EMAIL`         | `if-empty`                            | Recovery email of existing accounts                                             |
| `SYNC_ORG_UNIT`               | `create`                              | Org unit of existing accounts                                                   |
| `PROTECTED_GROUP`             | _(empty)_                             | Email of a Google Group whose members are exempt from suspension                |
| `PORT`                        | `8080`                                | HTTP listen port                                                                |
| `TOKEN_STORAGE_PATH`          | `/data/jw-tokens.json`                | File path where Justworks OAuth tokens are persisted                            |
| `WEBAPP_SESSION_STORAGE_PATH` | `/data/jw-webapp-session.json`        | File path where the admin-UI-managed webapp session is persisted (webapp mode)  |

## Field settings

New accounts always get every field from Justworks. The `SYNC_<FIELD>`
variables decide what happens to accounts that already exist:

| Value      | Existing account's field                                              |
| ---------- | --------------------------------------------------------------------- |
| `always`   | Follows Justworks: updated whenever the two differ                    |
| `if-empty` | Filled from Justworks only while it's blank in Google; never replaced |
| `create`   | Left alone: set only when the sync creates the account                |

## Informational

| Variable        | Default | Purpose                                                                                                                                 |
| --------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `BUILD_VERSION` | `dev`   | Injected by the Docker build (`--build-arg BUILD_VERSION=...`) and logged at startup. Not validated; safe to omit when running locally. |

## Notes

- **`DRY_RUN` and `SYNC_INCLUDE_NO_DEPARTMENT`** are string enums validated as
  `"true"` or `"false"` (not `1`/`0` or `yes`/`no`).
- **Numeric variables** are coerced from strings, so `"60"` and `60` both work.
- **An empty string is treated as unset.** If you provide `GOOGLE_DOMAIN=""`,
  validation fails the same way as omitting it.
