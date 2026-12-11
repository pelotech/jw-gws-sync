# JustWorks webapp API — spike findings

**Date:** 2026-04-24 **Source:** HAR capture from an admin session in
payroll.justworks.com (Chrome DevTools, directory browsing + two employee detail
views).

## TL;DR

The webapp talks to `api.payroll.justworks.com/data/*`. Authentication is
session-cookie-based (behind Cloudflare, with Okta-fronted login). Every API
call requires: the full cookie jar, a rotating `X-CSRF-Token` header, and an
`X-Active-Company-Id` header scoping the company. The data model gives us
everything the existing sync needs, but **the directory-list endpoint omits work
email for full-time employees**, so we need an N+1 per-member fetch to get
`email_work`.

## Hosts

| Purpose         | Host                        |
| --------------- | --------------------------- |
| Webapp shell    | `payroll.justworks.com`     |
| Data API        | `api.payroll.justworks.com` |
| Auth (Okta IDP) | `login.justworks.com`       |

All API traffic originates from `payroll.justworks.com` (see `Origin`/`Referer`
headers).

## Authentication

### Login flow (NOT used by this service)

The webapp uses Okta Identity Engine:

1. `POST login.justworks.com/idp/idx/introspect` with `{stateToken}`
2. `POST login.justworks.com/api/v1/internal/device/nonce` — device fingerprint
   registration
3. `POST login.justworks.com/idp/idx/identify` with
   `{identifier, credentials:{passcode}, stateHandle}`
4. Almost certainly an MFA factor verification step (not captured because the
   session cookie was already valid)

**Conclusion: programmatic login is not viable for a bridge-until-Partner-API
service.** Okta state tokens, device fingerprinting, and MFA together rule it
out. The service must accept a captured session from an admin's browser.

### Session cookies

The captured cookie jar is large (~80 cookies including analytics). The
API-relevant ones appear to be:

- `session_data` — app session
- `jw_company_id`, `jw_cx`, `jw_bu` — company/business-unit scoping
- `unify_session_id`, `unify_visitor_id`, `user_data` — identity
- `_gorilla_csrf` — CSRF cookie (paired with the `X-CSRF-Token` header)
- `cf_clearance`, `__cf_bm` — Cloudflare bot-challenge clearance
- `jw_gsid_prod`, `jw_ls_prod` — additional session markers (observed on some
  requests, not all)

**In practice we pass the full `Cookie` header verbatim** — safer than trying to
pick out the load-bearing ones and risking breakage if the set changes. It's
also easier to paste from DevTools.

### Required headers on every API call

```
Cookie: <full cookie header from browser>
X-CSRF-Token: <token>
X-Active-Company-Id: company_01k3pf9pffcn1cvf9kjtdeay4v
Accept: */*
Origin: https://payroll.justworks.com
Referer: https://payroll.justworks.com/
```

### CSRF token behavior

In the capture, different API calls carried different `X-CSRF-Token` values. Two
plausible explanations:

1. The token rotates per response (e.g., delivered in a response header or
   cookie update).
2. Tokens are valid for a session window and the capture spans multiple browser
   tabs with different pageload tokens.

**Bridge-mode strategy:** accept the CSRF token as a single config value and use
it for all calls until a 403 occurs. On 403, throw a clearly-labeled
`JustworksSessionExpiredError` pointing at the refresh-cookie runbook. Don't try
to auto-rotate — the bridge period is short and ops can refresh.

If the error rate is unacceptable in practice, we can later read
`Set-Cookie: _gorilla_csrf=...` from responses and re-use it, but that's
optimization.

## Endpoints

### `GET /data/companies/:company_id/manage-people`

Top-level directory listing. Response shape:

```
{
  employees:         { count, departments: [{name, employee_count, members: [...]}] },
  contractors:       { count, departments: [...] },
  third_party_admins:{ count, departments: [...] },
  terminated_members:{ count, departments: [...] },
  vendors:           { count, invited: [], not_invited: [] },
  customers:         { count, customers: [] },
  firm:              { ... }
}
```

Per-member item inside `departments[].members[]`:

```json
{
  "member_id": "member_01xxxxxxxxxxxxxxxxxxxxxx",
  "first_name": "Example",
  "last_name": "Employee",
  "preferred_name": "",
  "email": "", // empty for full_time_employee — see below
  "title": "Sr. SWE I",
  "desk_title": "Sr. SWE I",
  "phone_home": "",
  "phone_cell": "5555555555",
  "manager": {
    "member_id": "...",
    "first_name": "...",
    "last_name": "...",
    "preferred_name": ""
  },
  "profile_picture_url": "https://s3.amazonaws.com/DirectoryPhotos/...",
  "location": { "emoji_flag": "...", "name": "...", "country_code": "..." },
  "pay_schedule": "biweekly",
  "status": "", // populated for contractors ("active"), empty for employees
  "invitation_id": "",
  "office_name": "",
  "member_type": "full_time_employee"
}
```

Observed IDs:

- `full_time_employee`: ULID with `member_` prefix.
- `international_contractor`: bare UUID (no prefix) — needs care when typing.

### `GET /data/members/:member_id/admin-details`

Full per-member detail. Returns everything the sync diff engine compares:

```
member_id, user_id, okta_id, company_id, manager_member_id,
first_name, middle_name, last_name, preferred_name, suffix,
desk_title, department_id, department_name, start_date, office_id,
email_work, user_email, phone_cell, phone_home, phone_office,
member_status ("active"), termination_status (null | "..."),
member_type, has_pending_invite, is_rehired,
profile_picture_url, location {emoji_flag, name, country_code},
address {home_address, mailing_address, ...},
workdays [6],
manager { ...nested Member... },
company { ... }, office { ... },
...
```

This is our per-member source of truth. Map onto `JustworksMember` in
`src/types/justworks.ts`.

### `GET /data/members/:member_id/employee-profile`

Leaner alternative. Has `email_work`, manager, department, start_date,
desk_title. Missing `member_status` and `termination_status`. Prefer
`admin-details` unless payload size becomes an issue.

### `GET /data/viewer`

Session context endpoint. Call it once at startup to validate the session
(expect 200). Body shape could not be parsed from the HAR (the capture didn't
include it), so treat "200" as the signal; on 401/403 throw
`JustworksSessionExpiredError`.

## Mapping strategy for `listActiveMembers()`

The Partner client returns a flat list of `JustworksMember`. The webapp requires
two phases:

1. `GET /data/companies/:id/manage-people`
   - Collect `member_id` from `employees.departments[].members[]`
   - Collect `member_id` from `terminated_members.departments[].members[]`
     (needed so the sync can SUSPEND them in GWS)
   - Optionally collect `contractors.departments[].members[]` — **decision
     deferred** (current Partner-mode sync scope is unclear on contractors;
     match whatever `listActiveMembers` returns today)
2. For each `member_id`, `GET /data/members/:member_id/admin-details` and map to
   `JustworksMember`.

Rate-limiting: respect `RATE_LIMIT_DELAY_MS` between per-member calls. For a
~15-person company this is ~3–5 seconds total sync time.

## `JustworksMember` field mapping

| Current `JustworksMember` field | Source in webapp                                                                                                           | Notes                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `id`                            | `admin-details.member_id`                                                                                                  | —                                                                                      |
| `given_name`                    | `admin-details.first_name`                                                                                                 | —                                                                                      |
| `family_name`                   | `admin-details.last_name`                                                                                                  | —                                                                                      |
| `preferred_name`                | `admin-details.preferred_name`                                                                                             | omit if empty                                                                          |
| `emails[]`                      | `[{type:"WORK", address: admin-details.email_work}]` + optionally `[{type:"PERSONAL", address: admin-details.user_email}]` | user_email often personal gmail; include cautiously                                    |
| `phones[]`                      | `{WORK: phone_office, PERSONAL: phone_home, MOBILE: phone_cell}` — skip empties                                            | —                                                                                      |
| `job_title`                     | `admin-details.desk_title`                                                                                                 | —                                                                                      |
| `department.id`/`name`          | `admin-details.department_id`/`department_name`                                                                            | —                                                                                      |
| `manager.id`                    | `admin-details.manager_member_id`                                                                                          | —                                                                                      |
| `office`                        | `admin-details.office.name`                                                                                                | nested                                                                                 |
| `employment_start_date`         | `admin-details.start_date`                                                                                                 | `YYYY-MM-DD`                                                                           |
| `employment_end_date`           | `admin-details.termination_status` — **TBD**                                                                               | termination date may live elsewhere; use `null` for now if `member_status != "active"` |
| `employment_status`             | derive: `member_status=="active"` → `"ACTIVE"` else `"TERMINATED"`. `ON_LEAVE` TBD                                         | —                                                                                      |

Confirm the exact `termination_status` shape when we see a real terminated
member in a live run.

## Risks & caveats

- **ToS**: using the internal webapp API is a gray area. Accepted scope: bridge
  period only, running against the company's own JW tenant.
- **Cloudflare**: `cf_clearance` must be present. If Cloudflare issues a fresh
  JS challenge, cookies need re-capture.
- **CSRF rotation**: see above. Current mitigation is clear errors, not
  auto-rotate.
- **Session lifetime**: unknown from the static HAR. Needs to be observed in a
  live run. Expect hours, not days.
- **MFA**: adding MFA to the admin account does not affect this service's
  runtime (it only affects the browser-side login that produces the cookie).
- **Contractors vs employees ID format**: employees use ULIDs with `member_`
  prefix; international contractors use bare UUIDs. Tests should cover both.

## Config vars implied by these findings

Revises the original plan:

| Var                 | Purpose                                       |
| ------------------- | --------------------------------------------- |
| `JW_WEB_BASE_URL`   | `https://api.payroll.justworks.com`           |
| `JW_WEB_COOKIE`     | Full `Cookie` header value from browser       |
| `JW_WEB_CSRF_TOKEN` | `X-CSRF-Token` value                          |
| `JW_WEB_COMPANY_ID` | `company_01k3...` — the `X-Active-Company-Id` |

(Original plan listed `JW_WEB_SESSION_COOKIE`; renamed to `JW_WEB_COOKIE`
because we pass the whole jar. Added `JW_WEB_COMPANY_ID` which the original plan
missed.)

## What the plan needs updated

Minor refinements, no architecture change:

1. Env var list → add `JW_WEB_COMPANY_ID`, rename `JW_WEB_SESSION_COOKIE` →
   `JW_WEB_COOKIE`.
2. Phase 2 client signature →
   `new JustworksWebappClient({ baseUrl, cookie, csrfToken, companyId, logger })`.
3. `listActiveMembers` implementation → two-phase (manage-people → per-member
   admin-details).
4. Add mapping helper as described above.

Proceeding to Phase 1.
