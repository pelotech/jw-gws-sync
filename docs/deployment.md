# Deployment

From nothing to `jw-gws-sync` running in Kubernetes.

## Google service account

The service signs in to Google as a service account that acts as a Workspace
admin (domain-wide delegation).

1. In Google Cloud, create a service account in a project with the **Admin SDK
   API** enabled, and download a JSON key. The whole file is
   `GOOGLE_SERVICE_ACCOUNT_JSON`.
2. Copy the service account's **client ID**. In the Google Workspace Admin
   console, go to **Security → Access and data control → API controls → Manage
   Domain Wide Delegation** and add it with these scopes, comma-separated:

   ```
   https://www.googleapis.com/auth/admin.directory.user
   https://www.googleapis.com/auth/admin.directory.group
   https://www.googleapis.com/auth/admin.directory.group.member
   https://www.googleapis.com/auth/admin.directory.user.security
   ```

   The last one signs people who leave out of every session and revokes their
   app access (see
   [What the sync changes](operations.md#what-the-sync-changes)). Without it,
   they're still suspended and hidden from the directory, but each suspension
   is reported as an error.

   Two more are optional:
   - `https://www.googleapis.com/auth/admin.directory.userschema` lets the
     sync create the **Justworks** custom fields that hold each start date and
     the `JUSTWORKS_*_FIELDS`. Without it, everything else still syncs; the log
     warns once after each start (`Justworks fields unavailable in Google`).
   - `https://www.googleapis.com/auth/gmail.send` is for
     [welcome emails](operations.md#welcome-emails) and admin emails; also
     enable the **Gmail API** in the same Google Cloud project.

3. `GOOGLE_ADMIN_EMAIL`: the super admin the service acts as. Add other admins
   after it, comma-separated: none of them is ever suspended or removed from a
   group.
4. `GOOGLE_DOMAIN` and `EMAIL_DOMAIN`: the Workspace domain, e.g. `example.com`.
5. `GOOGLE_CUSTOMER_ID`: **Admin console → Account → Account settings**, or
   `my_customer`.

## Justworks access

### Webapp mode

Set `JW_CLIENT_MODE: webapp` and `SYNC_INTERVAL_MINUTES: "15"`: there are no
webhooks in this mode, so the schedule is the only trigger.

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
   Authenticator app (**+ → Enter a setup key**) or paste it into **Get an
   authenticator code** on the admin page (it stays in your browser). A code
   Okta accepts proves the key is right: the service makes its codes
   the same way.
4. Store the username as `JW_WEB_USERNAME`, the password as `JW_WEB_PASSWORD`
   and the setup key as `JW_WEB_TOTP_SECRET`. Since the account always has MFA,
   the key is what lets the service sign itself in again when its session
   expires; without it, someone has to enter a code on the admin page each
   time.

The service only reads from Justworks: the People directory, each person's
profile, admin notes and work history (for the current office), employees'
custom fields, and the company's offices. The work history also includes pay;
the service keeps only the office from it and never logs or stores the rest.
It never writes to Justworks.

> **Verify the permission.** Justworks' help center names **Manage employees**
> (Company HR) as the permission for employee profiles, but this setup hasn't
> been tested with a Third Party Admin yet, and Justworks offers no read-only
> version of it that we know of. After the first sync, check the admin page: an
> error like `Justworks 403 on /data/members/…/admin-details` means the account
> needs more access.

### Partner mode

1. Create an app in the Justworks Partner Portal. It needs the members API and
   webhook subscriptions. You get `JW_CLIENT_ID` and `JW_CLIENT_SECRET`, and set
   its redirect URI to `https://<host>/oauth/callback` (`JW_REDIRECT_URI`).
2. Generate a webhook secret (`openssl rand -hex 32`), set it as
   `WEBHOOK_SECRET`, and enter the same value in the Justworks webhook
   subscription.

## Credentials

Every credential becomes an environment variable of the same name. There are
two ways to supply them.

**From values**: put them under `secrets:` in a values file encrypted with
sops, e.g. decrypted by helm-secrets in Argo CD. The chart
creates the Secret and restarts the pod when it changes.

```yaml
secrets:
  # Justworks (webapp mode)
  JW_WEB_USERNAME: "..."
  JW_WEB_PASSWORD: "..."
  JW_WEB_TOTP_SECRET: "..."
  # Admin page (basic auth; the user is ADMIN_USERNAME, default "admin")
  ADMIN_PASSWORD: "<long random string>"
  # Google
  GOOGLE_SERVICE_ACCOUNT_JSON: "{ ... the whole key file ... }"
```

**From an existing Secret**: create `jw-gws-sync-secrets` (or set
`secretName`) with the same keys under `stringData`, and leave `secrets` empty.

In partner mode, replace the three `JW_WEB_*` keys with `JW_CLIENT_ID`,
`JW_CLIENT_SECRET`, `JW_REDIRECT_URI` and `WEBHOOK_SECRET`.

Settings that aren't secret go under `env:`. Every variable is listed in
[`configuration.md`](configuration.md).

## Install the chart

```yaml
# values.yaml
env:
  JW_CLIENT_MODE: webapp
  SYNC_INTERVAL_MINUTES: "15"
  GOOGLE_DOMAIN: example.com
  EMAIL_DOMAIN: example.com
  GOOGLE_ADMIN_EMAIL: admin@example.com,backup-admin@example.com
  GOOGLE_CUSTOMER_ID: C0123abc4
  # Welcome emails are on; turn them off, or send them from another user
  # WELCOME_EMAIL_ENABLED: "false"
  # WELCOME_EMAIL_FROM: people@example.com
ingress:
  enabled: true
  host: jw-gws-sync.example.com
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt # your cluster's issuer
```

<!-- x-release-please-start-version -->

```sh
helm install jw-gws-sync \
  oci://ghcr.io/pelotech/charts/jw-gws-sync \
  --version 0.7.0 \
  --namespace jw-gws-sync --create-namespace \
  -f values.yaml
```

<!-- x-release-please-end -->

In Argo CD, point an `Application` at the same chart with these values and the
encrypted values file. Every chart value is in the [chart README](../charts/jw-gws-sync/README.md).

### Ingress

The chart's Ingress uses the `nginx` class (`ingress.className`) and serves
TLS from the `<host>-tls` Secret. It adds no annotations of its own: to have
cert-manager issue that certificate, set your cluster's issuer in
`ingress.annotations`, as in the values example above.

It sends every path to the service, which checks the admin password itself on
everything except `/healthz` and the Justworks webhook (checked by its signature). Set
`ADMIN_PASSWORD` before turning the Ingress on: the page shows personal data.

### Storage

A 1Gi `ReadWriteOnce` volume (`persistence.size`) is mounted at `/data`. It
holds the Justworks session (webapp) or OAuth tokens (partner), the sync
history and the record of first-day and last-day emails sent, so they survive
restarts. `helm uninstall` deletes it; after a reinstall, sign in or connect
again, and the history starts over.

## After deploying

1. Open `https://<host>/` and sign in with `admin` and `ADMIN_PASSWORD`.
2. **Webapp:** with `JW_WEB_TOTP_SECRET` set, the service signs in on its own;
   otherwise click **Sign in to Justworks** and enter the code.
   **Partner:** click **Connect to Justworks** and approve.
3. The service starts in dry run. Check the first syncs on the admin page
   (**Sync now** runs one straight away), then set `DRY_RUN: "false"`.
4. Set up [welcome emails](operations.md#welcome-emails) for new accounts;
   until then each one logs `Welcome email failed`.
