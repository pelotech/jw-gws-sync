# jw-gws-sync

A background service that keeps Google Workspace in sync with your Justworks
roster. Active employees get provisioned as Google users; terminations are
suspended; department-based Google Groups are created and reconciled.

## Status

- **Image:** `ghcr.io/pelotech/jw-gws-sync:v<version>`
- **Helm chart:** `oci://ghcr.io/pelotech/charts/jw-gws-sync`
- **Current version:** `0.2.0` <!-- x-release-please-version -->

Releases are cut automatically by
[release-please](https://github.com/googleapis/release-please) from conventional
commits on `main`.

## How it works

The sync runs on a timer (default every 60 minutes) and additionally reacts to
Justworks webhooks. On each sync:

1. **Fetch** active and on-leave members from Justworks via the Partner API
   (paginated, OAuth). On-leave members keep their accounts.
2. **Filter** by `SYNC_DEPARTMENTS` (comma-separated allowlist, or `*` for all).
3. **Fetch** existing Google Workspace users via a service account JWT.
4. **Link** each Justworks member to a Google user by the Justworks ID stored as
   Google's `externalId` field; linked members keep their Google address. New
   members get their Justworks work email, or a generated
   `firstname.lastname@<domain>`.
5. **Diff** — a pure, fully-tested function computes the set of creates,
   updates, and suspensions. Members in `PROTECTED_GROUP` are exempt from
   suspension.
6. **Execute** — mutations are applied sequentially with `RATE_LIMIT_DELAY_MS`
   spacing. If `DRY_RUN=true`, user and group changes are logged only. If the
   suspension count exceeds `MAX_DELETES_PER_SYNC` (default 10), the sync stops
   before any writes — a circuit breaker against mass deletes.

After the user sync, department-based Google Groups (named
`<GROUP_PREFIX>-<department>`) are created if missing and their membership is
reconciled.

## Quickstart

Create the credentials Secret, install the chart, then complete the one-time
OAuth bootstrap on the admin page, `https://<host>/`. The full walkthrough, with the Secret
shape and the install command, is in [`docs/deployment.md`](docs/deployment.md).

## Documentation

- [`docs/deployment.md`](docs/deployment.md) — prerequisites, secret shape, Helm
  install, ingress
- [`docs/configuration.md`](docs/configuration.md) — every environment variable
- [`docs/operations.md`](docs/operations.md) — OAuth bootstrap, dry-run, circuit
  breaker, webhooks, troubleshooting

## Development

Tools come from the Nix flake. With [Nix](https://nixos.org/download) and
[direnv](https://direnv.net) installed:

```sh
direnv allow    # loads the dev shell (and .env, if present)
just setup      # npm ci, prek hooks (pre-commit + commit-msg), apm install
```

```sh
prek run --all-files  # every check CI runs: lint, fmt, type-check, tests, workflow and secret scans
npm run dev           # run with --watch
npm test              # unit tests (node --test)
just run-dry          # build the image and run it with .env against real Justworks/Google, DRY_RUN forced on
just scan             # Trivy scan of the image (HIGH/CRITICAL with a fix), as CI does before publishing
just chart            # helm lint + render the chart
```

Commit messages must follow
[Conventional Commits](https://www.conventionalcommits.org/); release-please
builds releases from them. CI runs the same `prek` hooks on every PR and on
`main` (`.github/workflows/pre-commit.yaml`). Renovate opens grouped dependency
PRs on Mondays.
