/** Justworks OAuth: admin page, authorize redirect, callback and disconnect */

import { randomBytes } from "node:crypto";
import { adminPage, redirect, redirectWith } from "../admin_page.ts";
import { requestTokens } from "../clients/justworks.ts";
import type { Config } from "../config.ts";
import { logger } from "../logger.ts";
import type { RouteHandler } from "../server.ts";
import type { TokenStore } from "./store.ts";

const STATE_TTL_MS = 10 * 60 * 1000;
const AUTHORIZE_URL = "https://payroll.justworks.com/oauth/authorize";

export function createOAuthRoutes(
  config: Config,
  tokenStore: TokenStore,
  details?: () => string,
): RouteHandler {
  /** state -> expiry (Unix ms); each state is accepted once. */
  const pendingStates = new Map<string, number>();

  function newState(): string {
    const now = Date.now();
    for (const [s, expiry] of pendingStates) {
      if (now > expiry) pendingStates.delete(s);
    }
    const state = randomBytes(32).toString("hex");
    pendingStates.set(state, now + STATE_TTL_MS);
    return state;
  }

  async function callback(params: URLSearchParams): Promise<Response> {
    const fail = (message: string) => redirectWith("/", "error", message);
    const error = params.get("error");
    if (error) {
      logger.error("OAuth callback received error", { error });
      return fail(error);
    }

    const state = params.get("state") ?? "";
    const expiry = pendingStates.get(state);
    pendingStates.delete(state);
    if (expiry === undefined || Date.now() > expiry) {
      logger.error("OAuth callback state unknown, reused or expired");
      return fail("Invalid state parameter");
    }

    const code = params.get("code");
    if (!code) return fail("Missing authorization code");

    try {
      await tokenStore.save(
        await requestTokens(config, {
          grant_type: "authorization_code",
          redirect_uri: config.jwRedirectUri,
          code,
        }),
      );
    } catch (err) {
      logger.error("OAuth token exchange failed", { error: String(err) });
      return fail("Token exchange failed");
    }
    logger.info("OAuth tokens obtained");
    return redirectWith("/", "success", "Connected successfully");
  }

  return async (req) => {
    const url = new URL(req.url);
    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /") {
      const connected = (await tokenStore.load()) !== null;
      return adminPage({
        query: url.searchParams,
        mode: "partner",
        dryRun: config.dryRun,
        details: details?.(),
        connected,
        status: connected
          ? "Connected to Justworks. The access token refreshes on its own."
          : "Not connected yet. Connect to start syncing.",
        body: connected
          ? `<form class="actions" method="POST" action="/oauth/disconnect"><button class="btn quiet" type="submit">Disconnect</button></form>`
          : `<div class="actions"><a class="btn" href="/oauth/authorize">Connect to Justworks</a></div>`,
      });
    }

    if (route === "GET /oauth/authorize") {
      const authUrl = new URL(AUTHORIZE_URL);
      authUrl.search = new URLSearchParams({
        client_id: config.jwClientId,
        redirect_uri: config.jwRedirectUri,
        response_type: "code",
        state: newState(),
      }).toString();
      return redirect(authUrl.href);
    }

    if (route === "GET /oauth/callback") return callback(url.searchParams);

    if (route === "POST /oauth/disconnect") {
      await tokenStore.clear();
      logger.info("OAuth tokens disconnected by admin");
      return redirectWith("/", "success", "Disconnected successfully");
    }

    return null;
  };
}
