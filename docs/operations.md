# Operations

Running `jw-gws-sync` day to day.

## The admin page

`https://<host>/` asks for `ADMIN_USERNAME` (default `admin`) and
`ADMIN_PASSWORD`. Without a password set, it's open to anyone who can reach it
and the service logs a warning at startup: set one before the page is
reachable, because it shows personal data from the log and can start sign-ins
and syncs. Basic auth sends the password with every request, so serve the page
over HTTPS only.

It shows:

- the Justworks connection, with the buttons to sign in, connect, disconnect or
  clear the session
- the last sync: when it ran, how long it took, and what it created, updated,
  suspended and skipped
- Justworks and Google counts: employees in scope, Google users, accounts
  linked to Justworks, and group changes
- **Welcome emails**: who can be sent their sign-in steps again
- **History**: the last 100 full syncs (not webhook syncs), newest first, each opening to who changed,
  which fields, and its errors (no field values). A run that repeats the one
  before it isn't listed again, so a dry run every few minutes doesn't fill it.
- every setting with its description, secrets shown only as set or not set
- the last 200 log lines

**Sync now** runs a full sync straight away (dry run still applies). History is
kept in `/data/history.json` and survives restarts; the last sync's numbers and
the log are in memory, so they're empty after a restart until the first sync,
which runs at startup.

## Signing in to Justworks (webapp mode)

The service signs in through Justworks' Okta with `JW_WEB_USERNAME` and
`JW_WEB_PASSWORD`. If the account has MFA, it must be **Google Authenticator**:
phone and push factors aren't supported.

- **With `JW_WEB_TOTP_SECRET`** the service makes the code itself, so it signs
  in on its own whenever there's no session or Justworks rejects it.
- **Without it**, click **Sign in to Justworks** on the admin page and type the
  current code (the form stays open for 5 minutes; a wrong code can be
  retried). When the session expires, the service starts a new sign-in on its
  own and waits on the page for the code; until someone enters it, syncs fail
  with `Justworks 401 on … — sign in again`.
- **Accounts without MFA** sign in on their own, with no code.

The session is saved on the volume (`/data/jw-webapp-session.json`, mode
`0600`) and used by the next sync without a restart. Justworks refreshes the
session cookies on every response and the service saves them, so a session
lasts as long as Justworks allows.

If sign-in fails with "Justworks sign-in page refused (bot check?)", Cloudflare
challenged the service. It doesn't try to get past that; try again later, and
if it keeps happening, ask Justworks about the service's address.

Justworks **employees** and **contractors** are synced; third-party admins
never are. Justworks has no work email for a contractor, so add a note to their
Justworks profile (**Notes**) titled `work-email` (`CONTRACTOR_EMAIL_NOTE`,
case-insensitive) whose text is their address on `EMAIL_DOMAIN`, e.g.
`ana@example.com`. Addresses in other notes are ignored. A contractor without
that note is skipped and logged (`Contractor skipped: no work email note`).
Removing the note later suspends their account, like a departure. Contractors
are synced in webapp mode only.

**Changing the address.** Get the note right before the first live sync. Once
an account is linked (stamped with the person's Justworks ID on its first live
update), the sync finds it by that ID and never renames it. A different
address in the note, or in an employee's Justworks work email, is then
ignored, and each sync logs `Work email in Justworks differs from the linked
Google account; not renamed`. To change it, rename the account in the Admin
console (Google keeps the old address as an alias, and the link holds), or
add the new address as an alias. Before an account is linked, a changed
address is looked up fresh: if no Google account has it, a new one is created
and the old one is left as is.

## Connecting to Justworks (partner mode)

1. Open the admin page and click **Connect to Justworks**.
2. Sign in to Justworks with an admin account and approve.
3. Justworks redirects to `/oauth/callback`. The service saves the tokens to
   `/data/jw-tokens.json` and refreshes the access token on its own.

Until this is done, syncs fail with "OAuth flow has not been completed". To
reconnect, click **Disconnect** and connect again.

Justworks also sends events to `POST /webhooks/justworks`:

- The `x-justworks-signature` header must be the HMAC-SHA256 of the body with
  `WEBHOOK_SECRET`; anything else gets a `401`.
- The service answers `200` at once and syncs the one member afterwards, once
  any running full sync has finished. A repeat of the same event within an hour
  is ignored.
- A terminated member's account is suspended (unless protected); no account is
  ever created for one. Groups are left to the next full sync.

### Moving from webapp to partner mode

1. Set `JW_CLIENT_ID`, `JW_CLIENT_SECRET`, `JW_REDIRECT_URI` and
   `WEBHOOK_SECRET`.
2. Set `JW_CLIENT_MODE: partner` (or remove it: partner is the default).
3. Deploy and connect as above. Nothing else changes: the sync is the same in
   both modes.

Once partner mode has run well, the webapp code can go: `src/webapp/`,
`src/clients/justworks_webapp.ts`, the `jwWeb*` settings and their docs, and
the webapp branch in `main.ts`.

## Welcome emails

Each account the sync creates gets an email at its recovery email, the
Justworks personal email the sync just set in Google: its new address and how
to set a password. No password is sent; the person uses Google's **Forgot
password?**, and Google sends the code to that recovery email.

It comes from the first `GOOGLE_ADMIN_EMAIL`, or from `WELCOME_EMAIL_FROM` when
that's set (a Workspace **user** with Gmail, not a group: the service sends as
that user). Until the setup below is done, each send fails and logs `Welcome
email failed`; the account is still created.

To set it up:

1. In the Admin console, allow users to recover their own password: **Security
   → Authentication → Account recovery → User account recovery**.
2. Check it by hand: create a test user with a recovery email, **don't sign in
   to it**, then try **Forgot password?** for it at accounts.google.com.
   Google's documentation doesn't say whether recovery works for an account
   that has never signed in; if it doesn't, reset that person's password in
   the Admin console instead.
3. Add the `gmail.send` scope and enable the Gmail API (see
   [deployment](deployment.md#google-service-account)).

**On the start date** (webapp mode), the same steps go once more, to the
recovery email Google has, with "Welcome: it's your first day" as the subject,
unless the account was created that day. Dates are in UTC, so in the Americas
it arrives the evening before.

Nothing is sent in a dry run, for accounts that already exist (apart from the
start-date email), or to members without a personal email. Set
`WELCOME_EMAIL_ENABLED: "false"` to turn welcome emails off, including the
resend list.

**Sending it again:** the admin page's **Welcome emails** list shows each
linked, active account with a recovery email **in Google**, as of the last
sync, with a **Send email** button. Use it when a personal email was added
after the account was created, or a send failed. It sends only to the
recovery email Google has, so the email never points at an address the reset
code wouldn't reach. A personal email added in Justworks appears once the sync
has copied it to Google (`SYNC_RECOVERY_EMAIL`, by default while Google's is
blank).

## Last-day notices

When an employee's last day is scheduled in Justworks (webapp mode), their manager
gets an email `LAST_DAY_NOTICE_DAYS` (default 5) days before it, or at once if
it's set later than that. It's deliberately generic, with no name and no date,
so one that reaches the wrong person tells them nothing:

> Someone on your team has an upcoming last day. Please check with HR about
> handing over their work.

It's sent once per person and last day (a changed last day sends a new one),
and the record in `/data/notices.json` keeps a restart from repeating it. If
that file is lost or unreadable, notices still in their window go again.
Contractors have no last day in Justworks, so they get none. Checks against a
mistake in the data or the setup:

- The last day must be a real date (YYYY-MM-DD) from today to
  `LAST_DAY_NOTICE_DAYS` ahead.
- The manager must be in the sync with an active Google account, and not the
  person themselves; otherwise nothing is sent, and the admins' error email
  says so once (`Last-day notice for … not sent: no active manager in
  Google`), so someone can tell the manager.
- More notices in one sync than `MAX_DELETES_PER_SYNC` sends none and reports
  an error, since that many at once more likely means bad data.
- A dry run sends nothing; the admins' change email and the history list each
  notice as `LAST_DAY_NOTICE <person>`.

A scheduled leaver stays active through their last day. The sync suspends the
account once Justworks marks them terminated, or once the day after their last
day is over in UTC (the afternoon of that day in the Americas), whichever
comes first. `LAST_DAY_NOTICE_DAYS: "0"`
turns notices off.

## Error and change emails

When a sync has errors, they're emailed from the sender (`WELCOME_EMAIL_FROM`,
or the first `GOOGLE_ADMIN_EMAIL`) to the sender and every `GOOGLE_ADMIN_EMAIL`.
When it creates, updates or suspends accounts, the same people get a summary:
one line per account, with the fields that changed (no values); failed changes
are in the error email instead. Both happen in a dry run too, so problems and
plans show up before going live: **the first dry run emails the whole plan**.
Each is sent again only when it changes, also across restarts (the last one
sent is read from the history), so a failure or a dry-run plan that repeats
every sync is sent once. Webhook syncs and group membership changes aren't
emailed; the admin page has the full log. They use the same Gmail setup as
welcome emails, and a failed send logs `Admin email (errors) failed` or `Admin
email (changes) failed`. `ADMIN_EMAILS` picks them: `errors,changes` (the
default), `errors`, `changes`, or `none`.

## Fields people can change

The sync sets names, job titles, departments, the work phone, the recovery
email and the manager. To stop people overriding the ones Justworks manages, in the Admin
console go to **Directory → Users → More options → Allow users to edit
profile** and clear **Name** and **Other personal info**. Job title and
department are admin-only already; so is the manager, which people can't edit
in their own profile. People can always change their own
recovery email in their Google Account; Google has no setting to lock it.

## Dry run

`DRY_RUN` is on unless it's set to `"false"`. In a dry run the service reads
Justworks and Google, works out every change, applies the safety limit, and
logs each change it would make as `[DRY RUN] …`, without writing to Google. The
Google client also refuses any write while dry run is on, so a missed check
fails loudly instead of writing.

## What the sync changes

- **Only accounts with a Justworks ID**, which the sync stamps on accounts it
  creates or links. Other accounts are never touched.
- **Profile fields**, each by its `SYNC_<FIELD>` setting (see
  [Field settings](configuration.md#field-settings)). By default the name, job
  title and department follow Justworks; the work phone and recovery email (the
  Justworks personal email, unless it's on the company domain) are only filled
  while blank; the org unit is set only on new accounts. A work phone of 11 to
  15 plain digits already has a country code, so it gets a `+` (`50377378743`
  becomes `+50377378743`); 10-digit US numbers stay as they are. Other phones,
  organizations, relations and external IDs are left alone.
- **Type of employee**: `Contractor` for Justworks contractors and limited
  access employees (the people in the contractors group), `FTE` for everyone
  else. It's the Admin console's
  **Employee information → Type of employee**. `SYNC_EMPLOYEE_TYPE` (default
  `always`).
- **Manager** (webapp mode): Google's manager relation is set to the Justworks
  manager's Google address, which fills the directory and Gmail's org chart. A
  manager outside the sync leaves it as it is. `SYNC_MANAGER` (default
  `always`) works like the other field settings.
- **Location, employee ID and start date** (webapp mode): the Justworks office
  (or the country, without one) becomes the work location; the Justworks
  employee ID becomes Google's Employee ID; the start date goes in the
  **Justworks → Start date** custom field. The first live sync creates the
  field and start dates are written from the sync after (it needs the `admin.directory.userschema` scope, see
  [deployment](deployment.md#google-service-account)). Admins and the person
  can see it. `SYNC_LOCATION`, `SYNC_EMPLOYEE_ID` and `SYNC_START_DATE`
  (default `always`) work like the other field settings; other locations and
  external IDs are left alone.
- **Other Justworks fields** (webapp mode): each label in
  `JUSTWORKS_PRIVATE_FIELDS` or `JUSTWORKS_PUBLIC_FIELDS` (comma-separated, any
  case), such as `github username`, is copied into a field of the same name in
  Google's **Justworks** custom fields (`githubUsername`). For employees it's
  the custom field in **Additional personal information**; for contractors,
  the admin note with that title. Private fields are seen by admins and the
  person, public ones by everyone in the domain (Justworks has no such
  setting to copy; its fields are seen by admins, and optionally the person).
  A label can't be in both lists. A new label's field is added to Google on the
  next live sync and filled from the sync after; moving a label to the other
  list changes who can see the field on the next live sync. Only listed labels
  are read, and a value removed in Justworks stays in Google.
- **Profile photo** (webapp mode): the Justworks photo is copied to accounts
  that have no Google photo yet, so a photo someone chose is never replaced.
  It's converted first: cropped square to 512 pixels and saved as a JPEG.
  Anything that can't be read as an image (a HEIC phone photo, for one) is
  reported once as an error for that person and nothing is uploaded; it's
  tried again each sync, and reported again after a restart.
  `SYNC_PHOTO: "false"` turns it off.
- **Suspension**: a member who leaves Justworks is suspended and hidden from
  the directory, then signed out of every session (web and devices), with
  every app's access to the account (OAuth tokens) and their app passwords
  revoked. That needs the `admin.directory.user.security` scope; if any of it
  fails, the account stays suspended and the error is emailed like other sync
  errors, but it isn't retried (finish it in the Admin console). On-leave
  members keep their accounts, and a suspended account is only reactivated,
  and shown in the directory again, for an active member. Suspending keeps the
  person's mail and files. The sync never
  deletes an account: when you delete one in the Admin console, Google offers
  to transfer its Drive and other data to someone else first.
- **Department groups** (`<GROUP_PREFIX>-<department>@`, described as "Managed
  by jw-gws-sync"): membership is made to match Justworks, so people added by
  hand are removed on the next full sync, except the `GOOGLE_ADMIN_EMAIL`
  addresses.
- **Everyone and contractors groups**: `ALL_STAFF_GROUP` (e.g. `everyone`) gets
  every synced person; `CONTRACTORS_GROUP` (e.g. `contractors`, webapp mode
  only) gets synced contractors and limited access employees (Justworks'
  international employees). Both are off unless set. A name without `@` is
  on `GOOGLE_DOMAIN`, and a missing group is created. **An existing group is
  used as it is**, so these groups only add: the sync removes only accounts
  linked to Justworks that no longer belong (people who left, or an employee
  in the contractors group). Anyone else in it, such as a service account,
  someone outside Justworks, a `PROTECTED_GROUP` member, someone outside
  `SYNC_DEPARTMENTS` or a `GOOGLE_ADMIN_EMAIL` address, stays.

## Safety limits

- **`MAX_DELETES_PER_SYNC`** (default 10): if a sync would suspend more
  accounts than this, it stops before writing anything and logs `Circuit
  breaker triggered`. This guards against a Justworks outage that returns an
  empty roster. Find the cause before raising the limit.
- **`PROTECTED_GROUP`**: members of this Google Group are never suspended. Use
  it for service accounts and anyone who isn't on the Justworks roster. If the group doesn't exist, the sync fails rather than running
  unprotected.
- **`GOOGLE_ADMIN_EMAIL`**: every address in the list is protected the same
  way, and never removed from a department group.

Protection covers suspension only: protected people who are in Justworks still
have their names and titles synced.

## Health and logs

`GET /healthz` always returns `200 {"status":"ok"}` and is the liveness probe.
There's no readiness probe: there's only one replica.

Logs are JSON lines on stdout. Useful messages:

- `Starting jw-gws-sync`: startup, with `buildVersion`.
- `Configuration loaded`: the settings, without secrets.
- `Scheduled sync starting` / `Scheduled sync completed`: each run, with its
  counts.
- `[DRY RUN] …`: a change dry run held back.
- `Circuit breaker triggered`: the safety limit stopped a sync.
- `Full sync failed` / `Action failed`: a whole run, or one change, failed.

Changes are applied one at a time and each is logged, so a failed sync shows how
far it got.

## Upgrading

Merging a release-please release PR tags the release and publishes the image
(`ghcr.io/pelotech/jw-gws-sync:v<version>` and `latest`) and the chart
(`oci://ghcr.io/pelotech/charts/jw-gws-sync:<version>`). Merges between
releases publish `main` and `sha-<commit>` images for testing.

To upgrade, change the chart version: `targetRevision` in the Argo CD
`Application`, or `--version` in `helm upgrade`. The pod is replaced, not rolled
(the volume can only be mounted once), so the page is down for a few seconds.

## Common issues

| Symptom                                                                       | Likely cause                                                                                     | Fix                                                                     |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Browser keeps asking for a password                                           | Wrong `ADMIN_USERNAME` or `ADMIN_PASSWORD`                                                       | Check both in the Secret                                                |
| `Justworks 401 on … — sign in again` or `No webapp session available`         | The session expired and Okta wants a code                                                        | Sign in on the admin page, or set `JW_WEB_TOTP_SECRET`                  |
| `Justworks 403 on /data/members/…/admin-details`                              | The Justworks account can't see employee profiles                                                | Give it **Company HR → Manage employees**                               |
| "Justworks sign-in page refused (bot check?)"                                 | Cloudflare challenged the sign-in                                                                | Try again later; ask Justworks if it persists                           |
| "OAuth flow has not been completed"                                           | Partner mode was never connected                                                                 | Click **Connect to Justworks** on the admin page                        |
| OAuth redirect fails                                                          | `JW_REDIRECT_URI` doesn't match the Justworks app or the ingress host                            | Make all three the same                                                 |
| Webhooks get `401`                                                            | `WEBHOOK_SECRET` differs from the Justworks subscription                                         | Set the same value in both                                              |
| Expected people aren't synced                                                 | `SYNC_DEPARTMENTS` leaves them out, or `SYNC_INCLUDE_NO_DEPARTMENT=false`                        | Check both                                                              |
| Sync fails with a 404 on the protected group                                  | `PROTECTED_GROUP` names a group that doesn't exist                                               | Fix the group address                                                   |
| Google `401 unauthorized_client` or `403 Not Authorized`                      | Delegation scopes missing, delegation not active yet, or the first `GOOGLE_ADMIN_EMAIL` is wrong | Check domain-wide delegation; changes can take a few hours              |
| Sync stops with "Circuit breaker"                                             | More suspensions than `MAX_DELETES_PER_SYNC`                                                     | Find the cause before raising the limit                                 |
| `Welcome email failed`                                                        | Missing `gmail.send` scope, Gmail API off, or the sender isn't a Workspace user with Gmail       | Fix the setup, then send that person the steps by hand                  |
| `Work email in Justworks differs from the linked Google account; not renamed` | The address changed in Justworks (or a contractor's note) after the account was linked           | Rename the account in the Admin console, or add the address as an alias |
