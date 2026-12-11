/** Admin page for the Justworks webapp session: signing in */

import {
  adminPage,
  escapeHtml,
  redirect,
  redirectWith,
} from "../admin_page.ts";
import { type Logger, logger } from "../logger.ts";
import type { RouteHandler } from "../server.ts";
import { LoginError, type WebappLogin } from "./login.ts";
import type { WebappSessionStore } from "./store.ts";
import { TOTP_TOOL } from "./totp_tool.ts";

const signIn = (again: boolean) =>
  `<form method="POST" action="/webapp-session/login"><button class="btn" type="submit">${again ? "Sign in again" : "Sign in to Justworks"}</button></form>`;

const CODE = `<form method="POST" action="/webapp-session/code">
        <label for="code">Google Authenticator code</label>
        <p class="note">You have 5 minutes; after that, start sign-in again.</p>
        <input id="code" class="code" name="code" required inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" autofocus>
        <div class="actions"><button class="btn" type="submit">Finish sign-in</button></div>
      </form>`;

const CLEAR = `<form method="POST" action="/webapp-session/clear"><button class="btn quiet" type="submit">Clear session</button></form>`;

type Login = Pick<WebappLogin, "start" | "submitCode" | "pending">;

/**
 * Sign in without anyone at the page: works when Okta asks for no code or the
 * TOTP secret answers it. A code Okta still wants is left for the admin page.
 */
export async function signInUnattended(
  login: Login,
  store: WebappSessionStore,
  log: Pick<Logger, "error" | "warn">,
): Promise<boolean> {
  // A new sign-in would cancel the one an admin is entering a code for.
  if (login.pending()) return false;
  try {
    const result = await login.start();
    if (result.status === "signed-in") {
      await store.save(result.session);
      return true;
    }
    log.warn(
      "Justworks wants an authenticator code: sign in on the admin page",
    );
  } catch (error) {
    log.error("Justworks sign-in failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return false;
}

export function createWebappSessionRoutes(
  store: WebappSessionStore,
  login: Login,
  dryRun = true,
  details?: () => string,
): RouteHandler {
  /** Turns a sign-in failure into the page's error banner; other errors propagate. */
  const failed = (error: unknown) => {
    if (!(error instanceof LoginError)) throw error;
    logger.warn("Webapp sign-in from admin UI failed", {
      error: error.message,
    });
    const message = /bot check/.test(error.message)
      ? `${error.message}. Wait and try again; if it keeps happening, ask Justworks about this service's address.`
      : error.message;
    return redirectWith("/", "error", message);
  };

  return async (req) => {
    const url = new URL(req.url);
    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /") {
      const session = await store.load();
      const saved = session?.savedAt
        ? new Date(session.savedAt).toISOString().slice(0, 16).replace("T", " ")
        : "";
      const pending = login.pending();
      return adminPage({
        query: url.searchParams,
        mode: "webapp",
        dryRun,
        details: details?.(),
        connected: session !== null,
        status: pending
          ? "Enter the code from Google Authenticator to finish signing in."
          : session
            ? `Signed in to Justworks${saved ? ` (session saved ${escapeHtml(saved)} UTC)` : ""}.`
            : "No session yet. Sign in to start syncing.",
        body:
          (pending
            ? CODE
            : `<div class="actions">${signIn(session !== null)}${session ? CLEAR : ""}</div>`) +
          TOTP_TOOL,
      });
    }

    if (route === "POST /webapp-session/login") {
      try {
        const result = await login.start();
        if (result.status === "needs-code") return redirect("/");
        await store.save(result.session);
        logger.info("Webapp session signed in via admin UI");
        return redirectWith("/", "success", "Signed in");
      } catch (error) {
        return failed(error);
      }
    }

    if (route === "POST /webapp-session/code") {
      const code = String((await req.formData()).get("code") ?? "").trim();
      if (!/^\d{6}$/.test(code)) {
        return new Response("The code is 6 digits", { status: 400 });
      }
      try {
        const result = await login.submitCode(code);
        await store.save(result.session);
        logger.info("Webapp session signed in via admin UI");
        return redirectWith("/", "success", "Signed in");
      } catch (error) {
        return failed(error);
      }
    }

    if (route === "POST /webapp-session/clear") {
      await store.clear();
      logger.info("Webapp session cleared via admin UI");
      return redirectWith("/", "success", "Session cleared");
    }

    return null;
  };
}
