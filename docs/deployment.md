# Deployment

This guide walks an operator from zero to a running `jw-gws-sync` in a
Kubernetes cluster.

## Prerequisites

### 1. Justworks OAuth application

The service acts on behalf of a Justworks Partner app. You need:

- **Client ID** → `JW_CLIENT_ID`
- **Client Secret** → `JW_CLIENT_SECRET`
- **Redirect URI** → `JW_REDIRECT_URI` — must match the URL you'll expose via
  ingress. Pattern: `https://<host>/oauth/callback`.

Create the app in the Justworks Partner Portal. Refer to Justworks' own partner
API docs for the current UI and required scopes — the service uses the members
API and webhook subscriptions.

### 2. Google Workspace service account with domain-wide delegation

The service authenticates to Google as a service account that impersonates a
workspace admin.

1. In Google Cloud Console, create a service account in a project that has the
   **Admin SDK API** enabled.
2. Download its key as JSON → this entire file is the value of
   `GOOGLE_SERVICE_ACCOUNT_JSON`.
3. In the service account details, enable **domain-wide delegation** and copy
   the **client ID**.
4. In the Google Workspace Admin console → **Security → API controls →
   Domain-wide delegation**, add the client ID with these three scopes:

   ```
   https://www.googleapis.com/auth/admin.directory.user
   https://www.googleapis.com/auth/admin.directory.group
   https://www.googleapis.com/auth/admin.directory.group.member
   ```

5. Choose a super-admin user for the service to impersonate →
   `GOOGLE_ADMIN_EMAIL`. Add any other admins after it, comma-separated, to keep
   them from ever being suspended.
6. Note the workspace domain (e.g. `example.com`) → `GOOGLE_DOMAIN` and
   `EMAIL_DOMAIN`.
7. Note the customer ID (Admin console → Account → Account settings) →
   `GOOGLE_CUSTOMER_ID`.

### 3. Webhook HMAC secret

Generate a strong random secret (e.g. `openssl rand -hex 32`) and:

- Set it as `WEBHOOK_SECRET` in the service.
- Configure the same value in the Justworks webhook subscription settings.

The service verifies the `x-justworks-signature` header on every incoming
webhook using HMAC-SHA256. Mismatches return `401`.

### 4. Persistent storage

The service persists the Justworks OAuth refresh token at `/data/jw-tokens.json`
so the connection survives pod restarts. The Helm chart always provisions a
`ReadWriteOnce` PVC (`persistence.size`, default `1Gi`) mounted at `/data`; the
pod's `fsGroup` makes it writable by the service's uid 1993.

## Kubernetes Secret

Create a secret named `jw-gws-sync-secrets` (overridable via `values.yaml` →
`secretName`). Every key is injected as an env var of the same name. The keys
depend on `JW_CLIENT_MODE` (set it in `values.yaml` → `env:`).

Webapp mode (`JW_CLIENT_MODE: webapp`, the service signs in to Justworks):

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: jw-gws-sync-secrets
type: Opaque
stringData:
  # Justworks sign-in
  JW_WEB_USERNAME: "sync@example.com"
  JW_WEB_PASSWORD: "..."
  JW_WEB_TOTP_SECRET: "..." # optional: signs in again on its own when MFA is on

  # Admin page (basic auth; the user defaults to "admin")
  ADMIN_PASSWORD: "<long random string>"

  # Google
  GOOGLE_SERVICE_ACCOUNT_JSON: |
    { ... full service-account JSON ... }
  # The service acts as the first; none of them is ever suspended
  GOOGLE_ADMIN_EMAIL: "admin@example.com,backup-admin@example.com"
  GOOGLE_DOMAIN: "example.com"
  GOOGLE_CUSTOMER_ID: "C0123abc4"

  # Sync target
  EMAIL_DOMAIN: "example.com"
```

Or let the chart create it: put the same keys under `secrets:` in the values,
for example in a file encrypted with helm-secrets (sops), and the chart renders
`secretName` from them and restarts the pod when they change:

```yaml
secrets:
  JW_WEB_USERNAME: "..."
  JW_WEB_PASSWORD: "..."
```

Partner mode (the default) replaces the Justworks sign-in keys with the Partner
API ones and adds the webhook secret:

```yaml
stringData:
  JW_CLIENT_ID: "..."
  JW_CLIENT_SECRET: "..."
  JW_REDIRECT_URI: "https://jw-gws-sync.example.com/oauth/callback"
  WEBHOOK_SECRET: "<32-byte hex>"
```

The Justworks session and Partner tokens are kept on the `/data` volume, which
`helm uninstall` deletes: after reinstalling, sign in (or connect) again from
the admin page.

Non-secret tuning values (e.g. `SYNC_INTERVAL_MINUTES`, `DRY_RUN`) can go in the
same secret or be set via `values.yaml` → `env:`. See
[`configuration.md`](configuration.md) for the full list.

## Install the chart

<!-- x-release-please-start-version -->

```sh
helm install jw-gws-sync \
  oci://ghcr.io/pelotech/charts/jw-gws-sync \
  --version 0.3.0 \
  --namespace jw-gws-sync --create-namespace \
  -f values.yaml
```

<!-- x-release-please-end -->

The service starts in dry run (`DRY_RUN` defaults to `true`): it logs what it
would change and writes nothing to Google. Every value is listed in the
[chart README](../charts/jw-gws-sync/README.md). To go live once the dry-run
logs look right:

```yaml
env:
  DRY_RUN: "false"
```

## Ingress / external URL

Turn on the chart's Ingress (nginx class, certificate from cert-manager's
`letsencrypt` issuer, as the other pelo.tech services do), and set
`ADMIN_PASSWORD` in the Secret first: the admin page asks for it.

```yaml
ingress:
  enabled: true
  host: jw-gws-sync.pelo.tech
```

It routes every path to the service, which handles the rest:

- The admin page, `https://<host>/`, and its actions need the admin password.
- Partner mode: Justworks POSTs to `https://<host>/webhooks/justworks` (checked
  by its signature, not the password), and `JW_REDIRECT_URI` must be
  `https://<host>/oauth/callback`.

## Post-deploy

Syncs fail until the OAuth bootstrap is complete. Follow
[`operations.md → First-run OAuth bootstrap`](operations.md#first-run-oauth-bootstrap).

Review the first dry-run sync's logs before setting `DRY_RUN=false`.
