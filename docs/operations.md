# Operations

Day-2 operation of `jw-gws-sync`: bootstrapping, safe rollouts, webhooks, and
troubleshooting.

## First-run OAuth bootstrap

The Justworks connection requires a one-time OAuth authorization by a
Justworks-admin user. Until it's done, every sync fails with "OAuth flow has not
been completed".

1. Ensure ingress routes `https://<host>/` and `https://<host>/oauth*` to the
   service.
2. Open `https://<host>/` in a browser. The admin page shows "Not connected".
3. Click **Connect to Justworks**. You are redirected to Justworks, sign in with
   an admin account, and approve.
4. Justworks redirects back to `/oauth/callback`; the service exchanges the code
   and persists tokens to `jw-tokens.json` in `DATA_DIR` (default `/data`).
5. The admin page now shows "Connected". The access token is refreshed
   automatically when it expires.
6. The next scheduled sync uses the tokens. Restart the pod to sync right away
   (the scheduler syncs once at startup).

To revoke and re-bootstrap, click **Disconnect** on the admin page or
delete `jw-tokens.json` in `DATA_DIR` and restart the pod.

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

Every address in `GOOGLE_ADMIN_EMAIL` (comma-separated) is protected the same
way, and is also never removed from a department group. The service signs in to
Google as the first one.

## What the sync owns

- **Users with a `justworks_id`** (stamped on accounts it creates or links).
  Users without one are never touched.
- **On-leave members** keep their accounts: they are neither suspended nor, if
  already suspended in Google, unsuspended. Only `ACTIVE` members are
  unsuspended.
- **Profile fields**, each per its `SYNC_<FIELD>` setting (see
  configuration.md → "Field settings"). By default name, title and
  department follow Justworks; the work phone and recovery email (the
  Justworks personal email, unless it's on the company domain) are only
  filled while blank, so values people set themselves stay; and the org unit
  is set only on new accounts, so OUs placed by hand stay. The
  `justworks_id` external ID is always stamped. Other phones, organizations
  and external IDs are left as they are.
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
same internal API that justworks.com itself uses. Set `JW_CLIENT_MODE=webapp`.
The service signs in
with a Justworks username and password, or uses a session pasted from a
browser (see below).

Only the **employees** group of the Justworks directory is synced. Contractors
are not synced yet (they have no work email in Justworks), and third-party
admins never are.

**Known limitation:** Justworks webhooks are **Partner-API-only**. In webapp
mode the webhook and OAuth routes are not served and `WEBHOOK_SECRET` is not
needed, so the scheduler is the sole sync trigger. Set `SYNC_INTERVAL_MINUTES=15` (the service
logs a warning at startup if the interval is greater than 30).

The admin page (`/`) also shows the last sync's numbers, how many people each
side holds, the settings (secrets only as set or not set) and the last 200 log
lines.

> **Set `ADMIN_PASSWORD` in the Secret.** The admin page shows personal data
> from the log (names, emails, phones), can start a sign-in or a sync, and
> repeated wrong codes can lock the Justworks account. With a password set the
> browser asks for `ADMIN_USERNAME` (default `admin`) and the password; without
> one the page is open and the service logs a warning at startup. Basic auth
> sends the password with every request, so serve the page over HTTPS only.

### Signing in (recommended)

Set `JW_WEB_USERNAME` and `JW_WEB_PASSWORD` in the Secret. The account signs in
through Okta; if it has MFA, the factor must be **Google Authenticator** (phone and
push factors aren't supported).

- **With `JW_WEB_TOTP_SECRET`** (a dedicated account): the service generates
  the authenticator code itself. It signs in on its own whenever there is no
  session or Justworks rejects the current one, so no one has to step in. The
  secret is the text key Okta shows under "Can't scan?" when Google
  Authenticator is enrolled; enroll a separate account for the service rather
  than reusing a person's.
- **Without it** (a person's account): open the admin page (`/`), click **Sign in
  to Justworks**, and type the current Google Authenticator code into the form
  that appears (it stays open for 5 minutes). A wrong code shows Okta's message
  and can be retried. When the session later expires, syncs fail with
  `JustworksSessionExpiredError` until someone signs in again.

The service always tries to sign in again on its own when the session expires.
That succeeds when Okta asks for no code or the secret answers it. When Okta
wants a code, the attempt waits on the admin page for someone to type it in.

Either way the session is stored on the PVC (`/data/jw-webapp-session.json`,
mode `0600`) and the next scheduled sync uses it with no restart. Justworks
refreshes the session cookies on every response; the service saves them, so a
session lasts as long as Justworks allows.

If sign-in fails with "Justworks sign-in page refused (bot check?)", Cloudflare
challenged the service. It doesn't try to get around that; paste a session
instead.

### Pasting a session (fallback)

1. Sign in to `justworks.com` in a browser, open DevTools → **Network**, and
   open the **People** page.
2. From any `api.payroll.justworks.com/data/...` request, copy the `Cookie` and
   `X-Active-Company-Id` header values.
3. On the admin page, open **Use a pasted session instead**, paste them, and
   click **Save session**.

If a sync fails with `JustworksBotCheckError`, Cloudflare returned an HTML
challenge to a data request; sign in again or paste a fresh session.

### Switching back to Partner mode

Once Partner API credentials are issued:

1. Populate `JW_CLIENT_ID` / `JW_CLIENT_SECRET` / `JW_REDIRECT_URI`.
2. Set `JW_CLIENT_MODE=partner` (or remove it — `partner` is the default).
3. Redeploy. Complete the OAuth bootstrap flow as described above.
4. No other changes are needed — the sync core, diff engine, and Google client
   are identical in both modes.

### Removing the bridge

The webapp client is temporary. Once Partner mode is live and webhooks are
validated end to end, delete `src/clients/justworks_webapp.ts`, `src/webapp/`
(sign-in, TOTP, cookies, session store and page),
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
| Syncs fail with "OAuth flow has not been completed"         | OAuth never bootstrapped                                                             | Visit `/` and complete the flow                    |
| OAuth redirect loops or fails                               | `JW_REDIRECT_URI` does not exactly match the Justworks app config or the ingress URL | Align all three                                    |
| Sync skips expected members                                 | `SYNC_DEPARTMENTS` excludes them, or `SYNC_INCLUDE_NO_DEPARTMENT=false`              | Check both; logs print the filter on each run      |
| Webhooks return 401                                         | `WEBHOOK_SECRET` mismatch with Justworks config                                      | Rotate and re-save in both places                  |
| Sync fails with a 404 on the protected group                | `PROTECTED_GROUP` names a group that doesn't exist                                   | Fix the group email                                |
| Google API 403 `Not Authorized to access this resource/api` | Domain-wide delegation scopes not added, or wrong `GOOGLE_ADMIN_EMAIL`               | Re-check delegation setup in Admin console         |
| Sync aborts with "Circuit breaker"                          | Planned suspensions > `MAX_DELETES_PER_SYNC`                                         | Investigate roster; do not blindly raise the limit |
