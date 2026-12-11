/** Admin page for the Justworks webapp session: sign in, or paste one (bridge mode) */

import { escapeHtml, htmlPage, redirect, redirectWith } from "../admin_page.ts";
import { logger } from "../logger.ts";
import type { RouteHandler } from "../server.ts";
import { LoginError, type WebappLogin } from "./login.ts";
import type { WebappSessionStore } from "./store.ts";

const SIGN_IN = `<form method="POST" action="/webapp-session/login">
      <p class="hint"><button class="btn" type="submit">Sign in to Justworks</button></p>
    </form>`;

const CODE = `<form method="POST" action="/webapp-session/code">
      <label for="code">Google Authenticator code</label>
      <input id="code" name="code" required inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" autofocus>
      <p class="hint"><button class="btn" type="submit">Finish sign-in</button></p>
    </form>`;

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
  login?: Pick<WebappLogin, "start" | "submitCode" | "pending">,
): RouteHandler {
  /** Turns a sign-in failure into the page's error banner; other errors propagate. */
  const failed = (error: unknown) => {
    if (!(error instanceof LoginError)) throw error;
    logger.warn("Webapp sign-in from admin UI failed", {
      error: error.message,
    });
    return redirectWith("/webapp-session", "error", error.message);
  };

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
      const signIn = !login ? "" : login.pending() ? CODE : SIGN_IN;
      return htmlPage(
        "Justworks Webapp Session",
        url.searchParams,
        status + signIn + FORM,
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

    if (login && route === "POST /webapp-session/login") {
      try {
        const result = await login.start();
        if (result.status === "needs-code") return redirect("/webapp-session");
        await store.save(result.session);
        logger.info("Webapp session signed in via admin UI");
        return redirectWith("/webapp-session", "success", "Signed in");
      } catch (error) {
        return failed(error);
      }
    }

    if (login && route === "POST /webapp-session/code") {
      const code = String((await req.formData()).get("code") ?? "").trim();
      if (!/^\d{6}$/.test(code)) {
        return new Response("The code is 6 digits", { status: 400 });
      }
      try {
        const result = await login.submitCode(code);
        await store.save(result.session);
        logger.info("Webapp session signed in via admin UI");
        return redirectWith("/webapp-session", "success", "Signed in");
      } catch (error) {
        return failed(error);
      }
    }

    if (route === "POST /webapp-session/clear") {
      await store.clear();
      logger.info("Webapp session cleared via admin UI");
      return redirectWith("/webapp-session", "success", "Session cleared");
    }

    return null;
  };
}
