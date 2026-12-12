# jw-gws-sync

Keeps Google Workspace in step with the Justworks roster. Active employees and
contractors get Google accounts, people who leave are suspended, signed out and hidden from the directory, and each department gets a
Google Group whose members match Justworks. Contractors, the contractors group,
managers, locations, employee IDs, start dates and photos need webapp mode, the
mode that signs in to Justworks.

## Status

- **Image:** `ghcr.io/pelotech/jw-gws-sync:v<version>`
- **Helm chart:** `oci://ghcr.io/pelotech/charts/jw-gws-sync`
- **Current version:** `0.5.2` <!-- x-release-please-version -->

Releases are cut automatically by
[release-please](https://github.com/googleapis/release-please) from conventional
commits on `main`.

## How it works

The service reads Justworks one of two ways (`JW_CLIENT_MODE`):

- **`webapp`**: signs in to Justworks like a person and reads the same API the
  Justworks site uses. This is what runs today, while Partner API access is
  pending.
- **`partner`** (the default): the Justworks Partner API, with OAuth and
  webhooks.

Every `SYNC_INTERVAL_MINUTES` (default 60; 15 is recommended in webapp mode),
and on each Justworks webhook in partner mode, it:

1. **Reads** active and on-leave employees from Justworks, and in webapp mode
   contractors with a `work-email` note, keeping only the departments in
   `SYNC_DEPARTMENTS` (`*` for all).
2. **Reads** Google users through a service account with domain-wide
   delegation.
3. **Links** each employee to a Google user by the Justworks ID stored on the
   account. New employees get their Justworks work email, or
   `firstname.lastname@<domain>`.
4. **Works out** what to create, update and suspend. Accounts in
   `PROTECTED_GROUP` or `GOOGLE_ADMIN_EMAIL` are never suspended, and on-leave
   employees keep their accounts.
5. **Applies** the changes one at a time. It stops before writing anything if
   more than `MAX_DELETES_PER_SYNC` (default 10) accounts would be suspended.
   With `DRY_RUN` on (the default) it only logs what it would do.
6. **Updates** the department groups (`<GROUP_PREFIX>-<department>@<domain>`),
   and adds people to the everyone and contractors groups (`ALL_STAFF_GROUP`,
   `CONTRACTORS_GROUP`). It also sets each person's manager in Google.
7. **Emails** each new account its sign-in steps at the recovery email (the
   Justworks personal email), from the admin account (see
   [Welcome emails](docs/operations.md#welcome-emails)). Accounts are created
   as soon as someone appears in Justworks, before their start date, and the
   email goes again on the start date.
8. **Tells** a leaver's manager, with a generic email, a few days before their
   last day (see [Last-day notices](docs/operations.md#last-day-notices)).

The admin page at `https://<host>/` shows the connection, the last sync's
numbers, the sync history, who can be sent a welcome email again, every
setting and the recent log, and has buttons to sign in and to sync now.

## Quickstart (webapp mode)

1. [Create a Justworks account for the service](#a-justworks-account-for-the-service).
2. Create the Google service account
   ([`docs/deployment.md`](docs/deployment.md#google-service-account)).
3. Put the credentials in the Secret, or under `secrets:` in an encrypted values
   file, and install the chart
   ([`docs/deployment.md`](docs/deployment.md#credentials)).
4. Open the admin page, check the dry-run syncs, then set `DRY_RUN: "false"`.

## A Justworks account for the service

Give the service its own Justworks login rather than a person's. A **Third
Party Admin** doesn't count as a team member for Justworks pricing and is never
synced to Google itself.

1. In Justworks, go to **People**, add a person, and set **Employment Details →
   Profile Type** to **Third Party Admin**. Use an address that can receive the
   invite, such as a Google Group like `justworks-sync@<domain>`.
2. Once the invite is sent, give the account **only** the permission to see
   employees' profiles: **Company HR → Manage employees**. Leave Settings,
   Payments, payroll, benefits and documents off. Permissions can be changed
   later under **Company Settings → Permissions**.
3. Accept the invite and set a long random password. Signing up also requires
   MFA: choose **Google Authenticator**, click **Can't scan?** and copy the
   setup key. To finish, Okta asks for a code: add the key to the Google
   Authenticator app (**+ → Enter a setup key**), paste it into **Get an
   authenticator code** on the admin page (it stays in your browser), or
   generate one from the repo:

   ```sh
   printf 'Setup key: ' && read -rs KEY && echo && KEY="$KEY" node -e \
     'import("./src/webapp/totp.ts").then(m => console.log(m.totp(process.env.KEY.replace(/\s/g, ""))))'
   ```

   A code Okta accepts proves the key is right: the service makes its codes
   the same way.
4. Store the username as `JW_WEB_USERNAME`, the password as `JW_WEB_PASSWORD`
   and the setup key as `JW_WEB_TOTP_SECRET`. Since the account always has MFA,
   the key is what lets the service sign itself in again when its session
   expires; without it, someone has to enter a code on the admin page each
   time.

The service only reads from Justworks: the People directory, each employee's
profile (name, title, department, phones, personal email, employment status) and
the account's own company. It never writes to Justworks.

> **Verify the permission.** Justworks' help center names **Manage employees**
> (Company HR) as the permission for employee profiles, but this setup hasn't
> been tested with a Third Party Admin yet, and Justworks offers no read-only
> version of it that we know of. After the first sync, check the admin page: an
> error like `Justworks 403 on /data/members/…/admin-details` means the account
> needs more access.

## Documentation

- [`docs/deployment.md`](docs/deployment.md): Google and Justworks setup,
  credentials, installing the chart, ingress
- [`docs/configuration.md`](docs/configuration.md): every environment variable
- [`docs/operations.md`](docs/operations.md): the admin page, signing in,
  welcome emails, dry run, safety limits, upgrades, troubleshooting

## Development

Tools come from the Nix flake. With [Nix](https://nixos.org/download) and
[direnv](https://direnv.net) installed:

```sh
direnv allow    # loads the dev shell (and .env, if present)
just setup      # npm ci, prek hooks (pre-commit + commit-msg), apm install
```

```sh
prek run --all-files  # every check CI runs: lint, fmt, type-check, tests, workflow and secret scans
npm run dev           # run with --watch, against the Justworks and Google in .env
npm test              # unit tests (node --test)
just run-dry          # build the image and run it with .env, DRY_RUN forced on
just scan             # Trivy scan of the image (HIGH/CRITICAL with a fix), as CI does before publishing
just chart            # helm lint + render the chart
```

Commit messages must follow
[Conventional Commits](https://www.conventionalcommits.org/); release-please
builds releases from them. CI runs the same `prek` hooks on every PR and on
`main` (`.github/workflows/pre-commit.yaml`). Renovate opens grouped dependency
PRs on Mondays.
