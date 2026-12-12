/** The admin page shell, shared by both client modes */

/** Where the admin page's docs links point. */
export const DOCS = "https://github.com/pelotech/jw-gws-sync/blob/main/docs";

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Relative redirect: keeps whatever scheme and host the browser used. */
export function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

/** Redirect to `path` with a success or error banner. */
export function redirectWith(
  path: string,
  kind: "success" | "error",
  message: string,
): Response {
  return redirect(`${path}?${new URLSearchParams({ [kind]: message })}`);
}

export interface AdminPageOptions {
  /** `?success=` / `?error=` become a banner. */
  query: URLSearchParams;
  mode: "partner" | "webapp";
  dryRun: boolean;
  /** Whether the service can read Justworks right now. */
  connected: boolean;
  /** One sentence on the connection, already escaped. */
  status: string;
  /** The actions for this mode, already escaped. */
  body: string;
  /** Stats, settings and log below the panel, already escaped. */
  details?: string;
}

/** The admin page: the Justworks to Google link, its status and the actions for this mode. */
export function adminPage(o: AdminPageOptions): Response {
  const banner = (["success", "error"] as const)
    .map((kind) => {
      const text = o.query.get(kind);
      return text
        ? `<p class="banner ${kind}" role="${kind === "error" ? "alert" : "status"}">${escapeHtml(text)}</p>`
        : "";
    })
    .join("");
  const mode = o.mode === "webapp" ? "Webapp sign-in" : "Partner API";
  const run = o.dryRun
    ? "Dry run: changes are only logged"
    : "Live: changes are written to Google";
  return new Response(
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Justworks to Google Workspace sync</title>
  <style>
    :root {
      --sand: #f4f2ef; --cream: #faf8f5; --ink: #2f2f2f; --text: #434343;
      --line: #d9d9d9; --blue: #00588b; --red: #a12a1f;
      /* Installed fonts only: the page makes no outside requests. */
      --display: "Avenir Next", Avenir, "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
      --body: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; margin: 0; }
    body { background: var(--sand); color: var(--text); font: 400 1rem/1.55 var(--body); padding: 2.5rem 1.25rem 4rem; }
    main { max-width: 48rem; margin: 0 auto; }
    .brand { display: flex; align-items: center; gap: 0.5rem; font: 600 1.25rem/1 var(--display); color: var(--ink); letter-spacing: -0.01em; }
    .bridge { display: flex; align-items: center; gap: 1rem; margin: 3.5rem 0 1rem; font: 600 clamp(1.5rem, 5vw, 2.25rem)/1.1 var(--display); color: var(--ink); letter-spacing: -0.02em; }
    .link { flex: 1; min-width: 2rem; height: 0; border-top: 3px dashed var(--line); }
    .connected .link { border-top: 3px solid var(--blue); }
    .facts { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 2rem; }
    .fact { font-size: 0.8125rem; padding: 0.25rem 0.625rem; border: 1px solid var(--line); border-radius: 999px; background: var(--cream); }
    .fact.live { border-color: var(--blue); color: var(--blue); }
    .panel { background: var(--cream); border: 1px solid var(--line); border-radius: 8px; padding: 1.5rem; }
    .status { color: var(--ink); font-weight: 500; }
    .status::before { content: ""; display: inline-block; width: 0.5rem; height: 0.5rem; border-radius: 50%; margin-right: 0.5rem; vertical-align: 0.1em; background: var(--line); }
    .connected .status::before { background: var(--blue); }
    .actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 1.25rem; }
    .banner { padding: 0.75rem 1rem; border-radius: 4px; margin-bottom: 1rem; border-left: 3px solid var(--blue); background: var(--cream); color: var(--ink); }
    .banner.error { border-left-color: var(--red); }
    .btn { font: 500 0.9375rem/1 var(--body); padding: 0.75rem 1.1rem; border-radius: 4px; border: 1px solid var(--ink); background: var(--ink); color: #fff; cursor: pointer; text-decoration: none; transition: background-color 0.2s, border-color 0.2s; }
    .btn:hover { background: var(--blue); border-color: var(--blue); }
    .btn.quiet { background: transparent; color: var(--ink); }
    .btn.quiet:hover { background: transparent; border-color: var(--blue); color: var(--blue); }
    :focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
    label { display: block; font-weight: 500; color: var(--ink); margin: 1rem 0 0.375rem; font-size: 0.9375rem; }
    input, textarea { width: 100%; font: 400 0.9375rem/1.4 var(--body); color: var(--ink); padding: 0.625rem 0.75rem; border: 1px solid var(--line); border-radius: 4px; background: #fff; }
    input:focus, textarea:focus { border-color: var(--blue); outline: none; box-shadow: 0 0 0 3px rgb(0 88 139 / 0.15); }
    .code { font: 500 1.5rem/1 var(--display); letter-spacing: 0.3em; width: 10ch; text-align: center; }
    textarea { min-height: 6rem; resize: vertical; }
    /* Masked without being a password field, which password managers would grab. */
    #totp-key { -webkit-text-security: disc; }
    .totp-out { margin-top: 0.75rem; display: flex; align-items: baseline; gap: 0.75rem; min-height: 2rem; }
    .totp-out .code { width: auto; font-size: 1.75rem; }
    details { margin-top: 1.5rem; border-top: 1px solid var(--line); padding-top: 1rem; }
    summary { cursor: pointer; color: var(--ink); font-weight: 500; }
    .note { font-size: 0.875rem; margin-top: 0.75rem; }
    .details > * { margin-top: 2.5rem; }
    .heading { display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin-bottom: 0.75rem; }
    .heading h2 { margin: 0; }
    .heading .btn { padding: 0.5rem 0.9rem; font-size: 0.875rem; }
    .wait, .busy .idle { display: none; }
    .busy .wait { display: inline-flex; align-items: center; gap: 0.5rem; }
    .busy .btn { pointer-events: none; color: var(--blue); border-color: var(--blue); }
    .wait::before { content: ""; width: 0.8em; height: 0.8em; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    h2 { font: 600 1.25rem/1.2 var(--display); color: var(--ink); margin-bottom: 0.75rem; }
    .details .note { margin: -0.25rem 0 0.75rem; }
    .stats { display: flex; flex-wrap: wrap; background: var(--cream); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
    .stat { flex: 1 1 7.5rem; padding: 0.875rem 1rem; margin-left: -1px; border-left: 1px solid var(--line); font-size: 0.8125rem; }
    .stat .n { display: block; font: 600 1.75rem/1.1 var(--display); color: var(--ink); font-variant-numeric: tabular-nums; }
    .details details { border-top: 1px solid var(--line); }
    .details summary { font: 600 1.25rem/1.2 var(--display); padding: 0.25rem 0; }
    table { width: 100%; border-collapse: collapse; margin-top: 0.75rem; font-size: 0.875rem; }
    td { padding: 0.4rem 0.5rem; border-bottom: 1px solid var(--line); vertical-align: top; overflow-wrap: anywhere; }
    td:first-child { font-weight: 500; color: var(--ink); width: 45%; }
    .log { list-style: none; padding: 0.75rem 0 0; max-height: 28rem; overflow-y: auto; font-size: 0.8125rem; line-height: 1.45; }
    .log li { padding: 0.3rem 0 0.3rem 0.75rem; border-left: 3px solid transparent; overflow-wrap: anywhere; }
    .log li.warn { border-left-color: #b7791f; }
    .log li.error { border-left-color: var(--red); }
    .log time { color: var(--ink); font-weight: 500; font-variant-numeric: tabular-nums; }
    .log .data { color: #6b6b6b; }
    .history > li { border-bottom: 1px solid var(--line); }
    .details .history summary { font: 500 0.875rem/1.45 var(--body); color: var(--ink); padding: 0; }
    .history ul { margin: 0.25rem 0 0; padding-left: 1.25rem; font-size: 0.8125rem; overflow-wrap: anywhere; }
    @media (max-width: 34rem) {
      .bridge { flex-direction: column; align-items: flex-start; gap: 0.5rem; }
      .link { flex: none; width: 0; height: 1.75rem; min-width: 0; border-top: 0; border-left: 3px dashed var(--line); margin-left: 0.5rem; }
      .connected .link { border-top: 0; border-left: 3px solid var(--blue); }
    }
    @media (prefers-reduced-motion: reduce) { .btn { transition: none; } .wait::before { animation: none; } }
  </style>
</head>
<body>
  <main class="${o.connected ? "connected" : ""}">
    <div class="brand"><svg width="22" height="14" viewBox="0 0 22 14" aria-hidden="true"><rect x="6" y="0" width="16" height="3" rx="1.5" fill="#00588b"/><rect x="3" y="5.5" width="16" height="3" rx="1.5" fill="#2f2f2f"/><rect x="0" y="11" width="16" height="3" rx="1.5" fill="#2f2f2f"/></svg>pelotech</div>
    <h1 class="bridge"><span>Justworks</span><span class="link" aria-hidden="true"></span><span>Google Workspace</span></h1>
    <div class="facts"><span class="fact">${mode}</span><span class="fact${o.dryRun ? "" : " live"}">${run}</span></div>${
      o.dryRun
        ? `
    <p class="note">To go live, set <code>DRY_RUN: "false"</code> in the Helm values and redeploy. <a href="${DOCS}/operations.md#dry-run">About dry runs</a>.</p>`
        : ""
    }
    ${banner}
    <section class="panel" aria-label="Justworks connection">
      <p class="status">${o.status}</p>
      ${o.body}
    </section>
    ${o.details ?? ""}
  </main>
</body>
</html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}
