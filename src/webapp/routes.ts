/** Admin UI routes for capturing a Justworks webapp session (bridge mode). */

import { logger } from "../logger.ts";
import type { WebappSessionStore } from "./store.ts";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function adminPageHtml(query: URLSearchParams): string {
  const successMsg = query.get("success") ?? "";
  const errorMsg = query.get("error") ?? "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Justworks Webapp Session - Admin</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f5f5f5; color: #333; padding: 2rem; }
    .container { max-width: 560px; margin: 0 auto; background: #fff; border-radius: 8px; padding: 2rem; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
    h1 { font-size: 1.25rem; margin-bottom: 0.5rem; }
    .subtitle { font-size: 0.85rem; color: #666; margin-bottom: 1.5rem; }
    .status { padding: 1rem; border-radius: 6px; margin-bottom: 1rem; font-size: 0.9rem; }
    .status.connected { background: #e6f9e6; border: 1px solid #4caf50; }
    .status.disconnected { background: #fce4e4; border: 1px solid #e53935; }
    .msg { padding: 0.75rem; border-radius: 6px; margin-bottom: 1rem; font-size: 0.9rem; }
    .msg.success { background: #e6f9e6; border: 1px solid #4caf50; }
    .msg.error { background: #fce4e4; border: 1px solid #e53935; }
    label { display: block; font-size: 0.85rem; font-weight: 600; margin-top: 0.75rem; margin-bottom: 0.25rem; }
    input, textarea { width: 100%; padding: 0.5rem; border: 1px solid #ccc; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85rem; }
    textarea { min-height: 5rem; resize: vertical; }
    .actions { margin-top: 1rem; display: flex; gap: 0.5rem; }
    .btn { padding: 0.6rem 1.2rem; border: none; border-radius: 6px; font-size: 0.9rem; cursor: pointer; color: #fff; }
    .btn-save { background: #1976d2; }
    .btn-save:hover { background: #1565c0; }
    .btn-clear { background: #e53935; }
    .btn-clear:hover { background: #c62828; }
    .hint { font-size: 0.8rem; color: #666; margin-top: 0.75rem; line-height: 1.4; }
  </style>
</head>
<body>
  <div class="container">
    <h1>Justworks Webapp Session</h1>
    <div class="subtitle">Bridge mode — paste values captured from justworks.com DevTools.</div>
    ${
      successMsg
        ? `<div class="msg success">${escapeHtml(successMsg)}</div>`
        : ""
    }
    ${errorMsg ? `<div class="msg error">${escapeHtml(errorMsg)}</div>` : ""}
    <div id="status" class="status disconnected">Loading&hellip;</div>
    <form method="POST" action="/webapp-session/save">
      <label for="cookie">Cookie header</label>
      <textarea id="cookie" name="cookie" required placeholder="_jw_session=...; other=..."></textarea>
      <label for="csrfToken">X-CSRF-Token</label>
      <input id="csrfToken" name="csrfToken" required autocomplete="off">
      <label for="companyId">X-Active-Company-Id</label>
      <input id="companyId" name="companyId" required autocomplete="off">
      <div class="actions">
        <button class="btn btn-save" type="submit">Save session</button>
      </div>
    </form>
    <form method="POST" action="/webapp-session/clear" style="margin-top: 1rem;">
      <button class="btn btn-clear" type="submit">Clear saved session</button>
    </form>
    <div class="hint">
      Values are stored in the service's persistent volume with file-mode 0600 and are never echoed back.
      The <code>/webapp-session/status</code> endpoint reports only whether a session exists.
    </div>
  </div>
  <script>
    async function refresh() {
      try {
        const res = await fetch("/webapp-session/status");
        const data = await res.json();
        const el = document.getElementById("status");
        if (data.has_session) {
          el.className = "status connected";
          const when = data.saved_at ? new Date(data.saved_at).toLocaleString() : "unknown";
          el.textContent = "Session present (saved: " + when + ")";
        } else {
          el.className = "status disconnected";
          el.textContent = "No session stored";
        }
      } catch (_) {
        // ignore
      }
    }
    refresh();
  </script>
</body>
</html>`;
}

function redirect(url: URL, target: string): Response {
  return Response.redirect(new URL(target, url.origin).toString(), 302);
}

export function createWebappSessionRoutes(
  store: WebappSessionStore,
): (req: Request) => Promise<Response | null> {
  return async (req: Request): Promise<Response | null> => {
    const url = new URL(req.url);

    if (req.method === "GET" && url.pathname === "/webapp-session") {
      return new Response(adminPageHtml(url.searchParams), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (req.method === "GET" && url.pathname === "/webapp-session/status") {
      const session = await store.load();
      if (session === null) {
        return Response.json({ has_session: false });
      }
      return Response.json({
        has_session: true,
        saved_at: session.savedAt
          ? new Date(session.savedAt).toISOString()
          : null,
      });
    }

    if (req.method === "POST" && url.pathname === "/webapp-session/save") {
      const form = await req.formData();
      const cookie = String(form.get("cookie") ?? "").trim();
      const csrfToken = String(form.get("csrfToken") ?? "").trim();
      const companyId = String(form.get("companyId") ?? "").trim();
      if (!cookie || !csrfToken || !companyId) {
        return new Response("All three fields are required", { status: 400 });
      }
      try {
        await store.save({ cookie, csrfToken, companyId });
        logger.info("Webapp session saved via admin UI");
        return redirect(
          url,
          `/webapp-session?success=${encodeURIComponent("Session saved")}`,
        );
      } catch (error) {
        logger.error("Failed to save webapp session", { error: String(error) });
        return redirect(
          url,
          "/webapp-session?error=" +
            encodeURIComponent(`Save failed: ${String(error)}`),
        );
      }
    }

    if (req.method === "POST" && url.pathname === "/webapp-session/clear") {
      await store.clear();
      logger.info("Webapp session cleared via admin UI");
      return redirect(
        url,
        `/webapp-session?success=${encodeURIComponent("Session cleared")}`,
      );
    }

    return null;
  };
}
