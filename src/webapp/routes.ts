/** Admin page for pasting a Justworks webapp session (bridge mode) */

import { escapeHtml, htmlPage, redirectWith } from "../admin_page.ts";
import { logger } from "../logger.ts";
import type { RouteHandler } from "../server.ts";
import type { WebappSessionStore } from "./store.ts";

const FORM = `<form method="POST" action="/webapp-session/save">
      <label for="cookie">Cookie header</label>
      <textarea id="cookie" name="cookie" required placeholder="_jw_session=...; other=..."></textarea>
      <label for="csrfToken">X-CSRF-Token (optional)</label>
      <input id="csrfToken" name="csrfToken" autocomplete="off">
      <label for="companyId">X-Active-Company-Id</label>
      <input id="companyId" name="companyId" required autocomplete="off">
      <p class="hint"><button class="btn" type="submit">Save session</button></p>
    </form>
    <form method="POST" action="/webapp-session/clear">
      <button class="btn danger" type="submit">Clear saved session</button>
    </form>
    <div class="hint">
      Paste values captured from justworks.com DevTools. They are stored on the
      service's volume with file mode 0600 and never shown again.
    </div>`;

export function createWebappSessionRoutes(
  store: WebappSessionStore,
): RouteHandler {
  return async (req) => {
    const url = new URL(req.url);
    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /webapp-session") {
      const session = await store.load();
      const status = session
        ? `<div class="status ok">Session present (saved ${escapeHtml(
            session.savedAt
              ? new Date(session.savedAt).toISOString()
              : "unknown",
          )})</div>`
        : `<div class="status missing">No session stored</div>`;
      return htmlPage(
        "Justworks Webapp Session",
        url.searchParams,
        status + FORM,
      );
    }

    if (route === "GET /webapp-session/status") {
      const session = await store.load();
      return Response.json(
        session
          ? {
              has_session: true,
              saved_at: session.savedAt
                ? new Date(session.savedAt).toISOString()
                : null,
            }
          : { has_session: false },
      );
    }

    if (route === "POST /webapp-session/save") {
      const form = await req.formData();
      const field = (name: string) => String(form.get(name) ?? "").trim();
      const session = {
        cookie: field("cookie"),
        companyId: field("companyId"),
        ...(field("csrfToken") ? { csrfToken: field("csrfToken") } : {}),
      };
      if (!session.cookie || !session.companyId) {
        return new Response("Cookie and company ID are required", {
          status: 400,
        });
      }
      await store.save(session);
      logger.info("Webapp session saved via admin UI");
      return redirectWith("/webapp-session", "success", "Session saved");
    }

    if (route === "POST /webapp-session/clear") {
      await store.clear();
      logger.info("Webapp session cleared via admin UI");
      return redirectWith("/webapp-session", "success", "Session cleared");
    }

    return null;
  };
}
