/** Justworks OAuth: admin page, authorize redirect, callback and disconnect */

import { randomBytes } from "node:crypto";
import { htmlPage, redirect, redirectWith } from "../admin_page.ts";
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
    const fail = (message: string) => redirectWith("/oauth", "error", message);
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
    return redirectWith("/oauth", "success", "Connected successfully");
  }

  return async (req) => {
    const url = new URL(req.url);
    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /oauth") {
      const tokens = await tokenStore.load();
      return htmlPage(
        "Justworks OAuth",
        url.searchParams,
        tokens
          ? `<div class="status ok">Connected. The access token refreshes automatically.</div>
    <form method="POST" action="/oauth/disconnect"><button class="btn danger" type="submit">Disconnect</button></form>`
          : `<div class="status missing">Not connected</div>
    <a class="btn" href="/oauth/authorize">Connect to Justworks</a>`,
      );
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

    if (route === "GET /oauth/status") {
      const tokens = await tokenStore.load();
      return Response.json(
        tokens
          ? {
              connected: true,
              accessTokenExpiresAt: new Date(tokens.expiresAt).toISOString(),
            }
          : { connected: false },
      );
    }

    if (route === "POST /oauth/disconnect") {
      await tokenStore.clear();
      logger.info("OAuth tokens disconnected by admin");
      return redirectWith("/oauth", "success", "Disconnected successfully");
    }

    return null;
  };
}
