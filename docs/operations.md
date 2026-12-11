# Operations

Day-2 operation of `jw-gws-sync`: bootstrapping, safe rollouts, webhooks, and
troubleshooting.

## First-run OAuth bootstrap

The Justworks connection requires a one-time OAuth authorization by a
Justworks-admin user. Until it's done, every sync fails with "OAuth flow has not
been completed".

1. Ensure ingress routes `https://<host>/oauth*` to the service.
2. Open `https://<host>/oauth` in a browser. You'll see a status page showing
   "Not connected".
3. Click **Connect to Justworks**. You are redirected to Justworks, sign in with
   an admin account, and approve.
4. Justworks redirects back to `/oauth/callback`; the service exchanges the code
   and persists tokens to `TOKEN_STORAGE_PATH` (default `/data/jw-tokens.json`).
5. Verify: `curl https://<host>/oauth/status` →
   `{"connected": true, "accessTokenExpiresAt": "..."}`. The access token is
   refreshed automatically when it expires.
6. The next scheduled sync uses the tokens. Restart the pod to sync right away
   (the scheduler syncs once at startup).

To revoke and re-bootstrap, `POST /oauth/disconnect` (from the admin UI) or
delete `TOKEN_STORAGE_PATH` and restart the pod.

## Dry-run workflow

Dry run is the default: writes happen only when `DRY_RUN` is explicitly
`"false"`. In dry-run mode the service:

- **Does** fetch Justworks members, Google users and groups, compute the full
  diff, run the circuit-breaker check, and log every planned user and group
  change.
- **Does not** call any Google Workspace mutation endpoint (no user created,
  updated, or suspended; no group created or changed). The sync logs instead
  of writing, and the Google client itself refuses any non-GET request while
  `DRY_RUN` is on, so a missed check fails loudly instead of writing.
- Still refreshes its own Justworks OAuth tokens (a token request, not a
  change to Justworks data).

Log lines starting `[DRY RUN]` show exactly what would change. When satisfied, set `DRY_RUN=false` and redeploy.

## Circuit breaker

`MAX_DELETES_PER_SYNC` (default `10`) protects against accidental mass
terminations — e.g. a Justworks API outage that returns an empty roster.

When the diff would suspend more users than the limit, the sync stops **before
any writes** (users and groups) and logs `Circuit breaker triggered` with the
count. Investigate the cause (often a Justworks paging/API issue) and either fix
the source data or raise `MAX_DELETES_PER_SYNC`.

## Protected group

Members of the group identified by `PROTECTED_GROUP` (a Google Group email) are
never suspended, even if they no longer appear as active in Justworks. Use this
for contractors, service accounts, or any workspace identity that shouldn't
follow the Justworks roster.

If `PROTECTED_GROUP` is set but the group doesn't exist (typo, deleted), the
sync fails with a 404 instead of running without protection. Protection covers
suspension only: names, titles and the org unit of protected users who are in
Justworks are still kept in sync.

## What the sync owns

- **Users with a `justworks_id`** (stamped on accounts it creates or links).
  Users without one are never touched.
- **On-leave members** keep their accounts: they are neither suspended nor, if
  already suspended in Google, unsuspended. Only `ACTIVE` members are
  unsuspended.
- **Profile fields**: name, the work phone, the primary organization's title
  and department, the recovery email (the Justworks personal email, unless it's
  on the company domain; cleared when removed in Justworks), and the
  `justworks_id` external ID. Other phones,
  organizations and external IDs are left as they are.
- **Org unit**: every linked user is moved back to `DEFAULT_ORG_UNIT_PATH` on
  each sync, so don't place them in other OUs by hand.
- **Department groups** (`<GROUP_PREFIX>-<department>@`, marked "Managed by
  jw-gws-sync"): membership is made to match the department exactly, so anyone
  added by hand is removed on the next full sync.

## Webhooks

Justworks events are delivered to `POST https://<host>/webhooks/justworks`.

- **Signature verification**: the `x-justworks-signature` header must be
  `WEBHOOK_SECRET`-HMAC-SHA256 of the raw body. Mismatches → `401`.
- **Deduplication**: the handler keeps a 1-hour in-memory dedup cache keyed on
  member ID and event timestamp, so a Justworks retry won't cause duplicate
  processing within that window.
- **Response**: the service responds `200` immediately after verification and
  processes the event asynchronously.

A webhook syncs only the affected member's account, after any running full sync
finishes. A terminated member's linked account is suspended (unless protected);
no account is ever created for one. Group membership is left to the next full
sync.

## Bridge mode: webapp client

When Partner API credentials are not available, the service can run against the
same internal API that justworks.com itself uses. Set `JW_CLIENT_MODE=webapp`
and `JW_WEB_BASE_URL=https://api.payroll.justworks.com`. The session cookie,
CSRF token, and company ID are provided separately (see below).

**Known limitation:** Justworks webhooks are **Partner-API-only**. In webapp
mode the webhook and OAuth routes are not served and `WEBHOOK_SECRET` is not
needed, so the scheduler is the sole sync trigger. Set `SYNC_INTERVAL_MINUTES=15` (the service
logs a warning at startup if the interval is greater than 30).

### Capturing the session (admin UI — recommended)

1. Sign in to `justworks.com` as a payroll admin in a fresh browser session.
2. Open DevTools → **Network** tab, check **Preserve log**.
3. Navigate to the admin **People** page so the app makes a request to
   `api.payroll.justworks.com/data/*`.
4. Pick any `data/members/...` request and copy three header values:
   - `Cookie` header value
   - `X-CSRF-Token` header value
   - `X-Active-Company-Id` header value
5. Open `https://<host>/webapp-session` on the deployed service, paste the three
   values into the form, and click **Save session**. The values are written to
   the PVC (`/data/jw-webapp-session.json`, mode `0600`).
6. The next scheduled sync picks up the new session — **no pod restart
   required.** The page's status line flips to "Session present".

### Capturing the session (env-var seeds — alternative)

For a first-boot bootstrap without opening the admin UI, set the three values as
env vars (`JW_WEB_COOKIE`, `JW_WEB_CSRF_TOKEN`, `JW_WEB_COMPANY_ID`) in the
Secret and redeploy. If an admin-UI-saved session exists on the PVC, it wins.

### Session expiry runbook

When a sync errors with `JustworksSessionExpiredError`, the captured session has
expired (typically within hours, not days — Justworks does not expose a stable
API token for webapp sessions).

1. Repeat the capture steps from a fresh browser sign-in.
2. Open `https://<host>/webapp-session` and paste in the new values.
3. That's it — the next scheduled sync picks them up on its own.

If the service instead throws `JustworksBotCheckError`, Cloudflare returned an
interstitial HTML page. Refresh the `cf_clearance` cookie along with the session
cookie, paste into `/webapp-session`, and wait for the next sync.

### Switching back to Partner mode

Once Partner API credentials are issued:

1. Populate `JW_CLIENT_ID` / `JW_CLIENT_SECRET` / `JW_REDIRECT_URI`.
2. Set `JW_CLIENT_MODE=partner` (or remove it — `partner` is the default).
3. Redeploy. Complete the OAuth bootstrap flow as described above.
4. No other changes are needed — the sync core, diff engine, and Google client
   are identical in both modes.

### Removing the bridge

The webapp client is temporary. Once Partner mode is live and webhooks are
validated end to end, delete `src/clients/justworks_webapp.ts`, `src/webapp/`,
the `jwWeb*` config entries and their docs, the webapp branch in `main.ts`, and
this section.

## Health checks

`GET /healthz` always returns `200 {"status":"ok"}`; the liveness probe uses it.
There is no readiness probe: with a single replica there is nothing to shift
traffic to, and the OAuth pages must be reachable before the service is
connected.

## Observability

Logs are structured JSON on stdout. Useful searches:

- `"Starting jw-gws-sync"` — pod startup, includes `buildVersion`.
- `"Configuration loaded"` — dumps non-secret config at INFO.
- `"Scheduled sync starting"` / `"Scheduled sync completed"` — per-run
  boundaries; the latter carries the created/updated/suspended/… counts.
- `"[DRY RUN] <ACTION>"` — a change `DRY_RUN=true` held back.
- `"Circuit breaker triggered"` — `MAX_DELETES_PER_SYNC` tripped.
- `"Full sync failed"` / `"Action failed"` — a whole run, or one change, failed.
- `"Shutdown error"` — surfaced errors from the graceful-shutdown path.

Because all API mutations are sequential and log-wrapped, a failed sync leaves
breadcrumbs indicating exactly how far it got.

## Upgrading

Releases follow conventional commits on `main`. A release PR opened by
release-please bumps `Chart.yaml` (`version` + `appVersion`) and
`charts/jw-gws-sync/README.md` together. Merging it creates a git tag, an OCI
image at `ghcr.io/pelotech/jw-gws-sync:v<version>` (also `latest`), and a chart at
`ghcr.io/pelotech/charts/jw-gws-sync:<version>`.

Upgrade in-cluster:

```sh
helm upgrade jw-gws-sync oci://ghcr.io/pelotech/charts/jw-gws-sync \
  --version <new-version> \
  -n jw-gws-sync -f values.yaml
```

The Deployment uses the `Recreate` strategy: the old pod stops before the new
one starts (the volume is ReadWriteOnce), so expect a few seconds of downtime.
Merges between releases publish `main` and `sha-<short>` images for testing.

## Common issues

| Symptom                                                     | Likely cause                                                                         | Fix                                                |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Syncs fail with "OAuth flow has not been completed"         | OAuth never bootstrapped                                                             | Visit `/oauth` and complete the flow               |
| OAuth redirect loops or fails                               | `JW_REDIRECT_URI` does not exactly match the Justworks app config or the ingress URL | Align all three                                    |
| Sync skips expected members                                 | `SYNC_DEPARTMENTS` excludes them, or `SYNC_INCLUDE_NO_DEPARTMENT=false`              | Check both; logs print the filter on each run      |
| Webhooks return 401                                         | `WEBHOOK_SECRET` mismatch with Justworks config                                      | Rotate and re-save in both places                  |
| Sync fails with a 404 on the protected group                | `PROTECTED_GROUP` names a group that doesn't exist                                   | Fix the group email                                |
| Google API 403 `Not Authorized to access this resource/api` | Domain-wide delegation scopes not added, or wrong `GOOGLE_ADMIN_EMAIL`               | Re-check delegation setup in Admin console         |
| Sync aborts with "Circuit breaker"                          | Planned suspensions > `MAX_DELETES_PER_SYNC`                                         | Investigate roster; do not blindly raise the limit |
