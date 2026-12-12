# Development

## Setup

Tools come from the Nix flake. With [Nix](https://nixos.org/download) and
[direnv](https://direnv.net) installed:

```sh
direnv allow    # loads the dev shell (and .env, if present)
just setup      # npm ci, prek hooks (pre-commit + commit-msg), apm install
```

```sh
prek run --all-files  # every check CI runs: lint, fmt, type-check, tests, chart, workflow and secret scans
npm test              # unit tests (node --test)
npm run dev           # run with --watch, against the Justworks and Google in .env
just run-dry          # build the image and run it with .env, DRY_RUN forced on
just scan             # Trivy scan of the image (HIGH/CRITICAL with a fix), as CI does before publishing
just chart            # helm lint + render the chart
```

Node runs the TypeScript directly (type stripping): there is no build step, and
constructor parameter properties can't be used. `npm run dev` stores its
session and history in `DATA_DIR`, which defaults to `/data`; set
`DATA_DIR=.local` in `.env` (it's git-ignored).

Generated docs: `npm run docs:config` rewrites the table in
[`configuration.md`](configuration.md) from the descriptions in
`src/config.ts`, and the `helm-docs` hook rewrites the chart README from
`values.yaml` and `README.md.gotmpl`.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/);
release-please builds releases from them. CI runs the same `prek` hooks on
every PR and on `main`, and Renovate opens grouped dependency PRs on Mondays.

## Layout

- `main.ts` wires everything together: config, clients, stores, the sync, the
  scheduler and the HTTP routes.
- `src/sync.ts`: `SyncOrchestrator` runs full syncs and webhook syncs one at a
  time, applies the planned actions, and sends photos, notices and admin
  emails.
- `src/diff.ts`: pure planning. `toCanonical` turns a Justworks member into the
  sync's own shape; `computeSyncActions` compares it with Google and returns
  CREATE, UPDATE, SUSPEND, SKIP_PROTECTED or NO_CHANGE actions.
- `src/groups.ts`: department, everyone and contractors groups.
- `src/email.ts`: picks a new person's address.
- `src/config.ts`: every setting, as a Zod schema; the docs and the admin page
  read it too.
- Stores under `DATA_DIR`, each a small JSON file: `history.ts`, `notices.ts`,
  `oauth/store.ts`, `webapp/store.ts`.
- HTTP: `server.ts` chains `RouteHandler`s: the admin page
  (`admin_page.ts`, `admin_details.ts`), sign-in (`webapp/routes.ts`) or OAuth
  (`oauth/routes.ts`), and webhooks (`webhooks/`).

## The API clients

Each client only talks to its API; the sync decides what to do with the data.

- `src/clients/types.ts`: `JustworksReadClient`, the interface the sync uses,
  with two implementations that return the same `JustworksMember` shape
  (`src/types/justworks.ts`):
  - `justworks.ts`: the Partner API, with OAuth tokens from `oauth/store.ts`.
  - `justworks_webapp.ts`: the API the Justworks site uses, with a cookie
    session; `webapp/login.ts` signs in through Okta (password and TOTP).
- `src/clients/google.ts`: Google Admin Directory (users, groups, custom
  fields, photos, sign-out) and Gmail sending, as a service account with
  domain-wide delegation. Types are in `src/types/google.ts`.
- `src/clients/http.ts`: `fetchWithRetry` and `HttpError`, shared by all three.

## Tests

`node --test` runs `tests/*_test.ts`. Client tests stub `globalThis.fetch` and
check the requests; `sync_test.ts` uses a recording fake of the Google client
and a list of Justworks members.
