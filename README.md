# jw-gws-sync

Keeps Google Workspace in step with the Justworks roster. Active employees and
contractors get Google accounts, people who leave are suspended, signed out and
hidden from the directory, and each department gets a Google Group whose
members match Justworks. Contractors, managers, start dates, photos and more
need webapp mode, the mode that signs in to Justworks (see
[what each mode provides](docs/configuration.md#what-each-mode-provides)).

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

Every `SYNC_INTERVAL_MINUTES` (default 60; 15 is recommended in webapp mode)
it does the steps below. In partner mode a Justworks webhook also syncs the one
person it's about, leaving groups to the next full sync.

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
   as soon as someone appears in Justworks, before their start date, and in
   webapp mode the email goes again on the start date.
8. **Tells** a leaver's manager (webapp mode), with a generic email, a few days before their
   last day (see [Last-day notices](docs/operations.md#last-day-notices)).

The admin page at `https://<host>/` shows the connection, the last sync's
numbers, the sync history, who can be sent a welcome email again, every
setting and the recent log, and has buttons to sign in and to sync now.

## Quickstart (webapp mode)

1. [Create a Justworks account for the service](docs/deployment.md#webapp-mode).
2. Create the Google service account
   ([`docs/deployment.md`](docs/deployment.md#google-service-account)).
3. Put the credentials in the Secret, or under `secrets:` in an encrypted values
   file, and install the chart
   ([`docs/deployment.md`](docs/deployment.md#credentials)).
4. Open the admin page, check the dry-run syncs, then set `DRY_RUN: "false"`.

## Documentation

- [`docs/deployment.md`](docs/deployment.md): Google and Justworks setup
  (including the service's Justworks account), credentials, installing the
  chart, ingress
- [`docs/configuration.md`](docs/configuration.md): every environment variable
- [`docs/operations.md`](docs/operations.md): the admin page, signing in,
  welcome emails, dry run, what the sync changes, safety limits, upgrades,
  troubleshooting
- [`docs/development.md`](docs/development.md): working on the code

## Development

See [`docs/development.md`](docs/development.md): setup, commands, the code
layout and how the Justworks and Google clients fit together.
