/** The admin page's details: last sync, what each side holds, settings and the recent log */

import { escapeHtml, redirectWith } from "./admin_page.ts";
import { type Config, configShape, envName, SECRET_KEYS } from "./config.ts";
import { changeLine, errorLines, type HistoryEntry } from "./history.ts";
import type { LogEntry } from "./logger.ts";
import type { RouteHandler } from "./server.ts";
import type { SyncOrchestrator, WelcomeEntry } from "./sync.ts";

type LastRun = SyncOrchestrator["lastRun"];

const stat = (n: number | undefined, label: string) =>
  `<div class="stat"><span class="n">${n ?? "–"}</span><span>${label}</span></div>`;

const utc = (iso: string) => `${iso.slice(0, 19).replace("T", " ")} UTC`;

export const DOCS =
  "https://github.com/pelotech/jw-gws-sync/blob/main/docs/operations.md";

// Shows a spinner while the sync runs (about 10 s).
const heading = (dryRun: boolean) =>
  `<div class="heading"><h2>Last sync</h2><form method="POST" action="/sync" onsubmit="this.classList.add('busy')"><button class="btn quiet" type="submit"><span class="idle">Sync now${dryRun ? " (dry run)" : ""}</span><span class="wait">Syncing…</span></button></form></div>`;

function lastSync(config: Config, run: LastRun): string {
  if (!run) {
    return `<section>${heading(config.dryRun)}<p class="note">No sync has run yet. The first one runs at startup once Justworks is connected.</p></section>`;
  }
  const { result } = run;
  const s = result.summary;
  const c = result.counts;
  const groups = [config.allStaffGroup, config.contractorsGroup].filter(
    Boolean,
  );
  const errors = errorLines(result);
  return `<section>${heading(config.dryRun)}
      <p class="note">${utc(run.finishedAt)}, took ${(run.durationMs / 1000).toFixed(1)} s${result.dryRun ? ", dry run" : ""}.</p>
      <div class="stats">${stat(s.created, "created")}${stat(s.updated, "updated")}${stat(s.suspended, "suspended")}${stat(s.skipped, "skipped")}${stat(s.unchanged, "unchanged")}${stat(s.errored, "errors")}</div>
      ${errors.map((e) => `<p class="banner error">${escapeHtml(e)}</p>`).join("")}
      ${errors.length ? `<p class="note">What these mean and how to fix them: <a href="${DOCS}#common-issues">common issues</a>.</p>` : ""}
    </section>
    <section><h2>Justworks</h2>
      <div class="stats">${stat(c?.justworksFetched, "people")}${stat(c?.justworksInScope, "in scope")}</div>
    </section>
    <section><h2>Google Workspace</h2>
      <div class="stats">${stat(c?.googleUsers, "users")}${stat(c?.googleLinked, "linked")}${stat(c?.groupsCreated, "groups created")}${stat(c?.groupMembersAdded, "added to groups")}${stat(c?.groupMembersRemoved, "removed from groups")}</div>
      ${groups.length ? `<p class="note">Besides the department groups, people are added to ${escapeHtml(groups.join(" and "))}.</p>` : ""}
    </section>`;
}

function settings(config: Config): string {
  const rows = Object.keys(configShape.shape).map((key) => {
    const value = config[key as keyof Config];
    const shown = SECRET_KEYS.has(key)
      ? value
        ? "set"
        : "not set"
      : value === "" || value === undefined
        ? "(empty)"
        : value instanceof Set
          ? [...value].join(",")
          : String(value);
    const about = configShape.shape[key as keyof Config].description ?? "";
    return `<tr><td>${envName(key)}<br><span class="note">${escapeHtml(about)}</span></td>
          <td>${escapeHtml(shown)}</td></tr>`;
  });
  return `<details><summary>Settings</summary>
      <p class="note">Read-only here: they're set in the Helm values (<code>env</code> and <code>secrets</code>), and take effect on redeploy. <a href="https://github.com/pelotech/jw-gws-sync/blob/main/docs/configuration.md">All settings</a>.</p>
      <table>${rows.join("")}</table></details>`;
}

function log(entries: readonly LogEntry[]): string {
  const lines = [...entries]
    .reverse()
    .map(
      (e) =>
        `<li class="${e.level}"><time>${e.timestamp.slice(11, 19)}</time> ${escapeHtml(e.message)}${e.data ? ` <span class="data">${escapeHtml(JSON.stringify(e.data))}</span>` : ""}</li>`,
    );
  return `<details open><summary>Recent log</summary><ol class="log">${lines.join("") || "<li>Nothing logged yet.</li>"}</ol></details>`;
}

/** Past syncs, newest first; each opens to its changes and errors. */
function history(entries: readonly HistoryEntry[]): string {
  const runs = entries.map((e) => {
    const { created, updated, suspended, errored } = e.summary;
    const counts = Object.entries({ created, updated, suspended, errored })
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${n} ${k}`)
      .join(", ");
    const lines = [
      ...e.changes.map(changeLine),
      ...e.errors.map((x) => `Error: ${x}`),
    ];
    return `<li><details><summary>${utc(e.finishedAt)}${e.dryRun ? ", dry run" : ""}: ${escapeHtml(counts || "no changes")}</summary>
          <ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("") || "<li>Nothing changed.</li>"}</ul></details></li>`;
  });
  return `<details><summary>History</summary>
      <p class="note">The last 100 full syncs, kept across restarts. A run that repeats the one before it isn't listed again. Dry-run entries are what would have changed.</p>
      <ol class="log history">${runs.join("") || "<li>No syncs recorded yet.</li>"}</ol></details>`;
}

/** Who can be sent the welcome email again, with a button each. */
function welcome(people: readonly WelcomeEntry[]): string {
  const rows = people.map(
    (
      m,
    ) => `<tr><td>${escapeHtml(`${m.givenName} ${m.familyName}`)}<br><span class="note">${escapeHtml(m.primaryEmail)}</span></td>
          <td>${escapeHtml(m.recoveryEmail ?? "")}</td>
          <td><form method="POST" action="/welcome-email" onsubmit="this.classList.add('busy')"><input type="hidden" name="email" value="${escapeHtml(m.primaryEmail)}"><button class="btn quiet" type="submit"><span class="idle">Send email</span><span class="wait">Sending…</span></button></form></td></tr>`,
  );
  return `<details><summary>Welcome emails</summary>
      <p class="note">Sends the sign-in steps to the recovery email in Google, where its password reset code goes. New accounts get it on their own; use this when a recovery email was added later. The list is from the last sync.</p>
      <table>${rows.join("") || `<tr><td>Nobody with a recovery email in Google yet. Sending needs the <code>gmail.send</code> scope (see <a href="${DOCS}#welcome-emails">welcome emails</a>).</td></tr>`}</table></details>`;
}

/** Already escaped. Shows personal data from the log: keep the page off public routes. */
export function adminDetails(
  config: Config,
  run: LastRun,
  logs: readonly LogEntry[],
  welcomeList: readonly WelcomeEntry[] = [],
  past: readonly HistoryEntry[] = [],
): string {
  return `<div class="details">${lastSync(config, run)}${config.welcomeEmailEnabled ? welcome(welcomeList) : ""}${history(past)}${settings(config)}${log(logs)}</div>`;
}

/** POST /welcome-email: send a listed person the welcome email, then show the page. */
export function createWelcomeRoute(
  sync: Pick<SyncOrchestrator, "sendWelcome">,
): RouteHandler {
  return async (req) => {
    if (
      req.method !== "POST" ||
      new URL(req.url).pathname !== "/welcome-email"
    ) {
      return null;
    }
    const email = String((await req.formData()).get("email") ?? "");
    try {
      await sync.sendWelcome(email);
      return redirectWith(
        "/",
        "success",
        `Sent the welcome email for ${email}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return redirectWith("/", "error", `Welcome email not sent: ${message}`);
    }
  };
}

/** POST /sync: run a full sync now (dry run still applies), then show the page. */
export function createSyncNowRoute(
  sync: Pick<SyncOrchestrator, "fullSync">,
): RouteHandler {
  return async (req) => {
    if (req.method !== "POST" || new URL(req.url).pathname !== "/sync") {
      return null;
    }
    const { summary: s, errors, dryRun } = await sync.fullSync();
    if (errors.length) {
      const plural = errors.length === 1 ? "" : "s";
      return redirectWith(
        "/",
        "error",
        `Sync finished with ${errors.length} error${plural}: ${errors[0].error}`,
      );
    }
    return redirectWith(
      "/",
      "success",
      `Sync finished${dryRun ? " (dry run)" : ""}: ${s.created} created, ${s.updated} updated, ${s.suspended} suspended`,
    );
  };
}
