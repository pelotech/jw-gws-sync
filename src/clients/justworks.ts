/** Justworks Partner API client: OAuth tokens (refreshed on expiry or 401), retries, pagination */

import type { Config } from "../config.ts";
import type { Logger } from "../logger.ts";
import type { StoredTokens, TokenStore } from "../oauth/store.ts";
import type {
  JustworksListResponse,
  JustworksMember,
  JustworksTokenResponse,
} from "../types/justworks.ts";
import { fetchWithRetry, httpError } from "./http.ts";
import type { JustworksReadClient } from "./types.ts";

/**
 * POST to Justworks' token endpoint: an authorization-code exchange or a
 * refresh. A refresh response may omit refresh_token; the old one stays valid.
 */
export async function requestTokens(
  config: Config,
  params: Record<string, string>,
): Promise<StoredTokens> {
  const tokenUrl = `${config.jwBaseUrl.replace(/\/v1$/, "")}/oauth/token`;
  const response = await fetch(tokenUrl, {
    method: "POST",
    body: new URLSearchParams({
      client_id: config.jwClientId,
      client_secret: config.jwClientSecret,
      ...params,
    }),
  });
  if (!response.ok) throw await httpError("Justworks token", response);

  const data = (await response.json()) as Partial<JustworksTokenResponse>;
  const refreshToken = data.refresh_token ?? params.refresh_token;
  if (!data.access_token || !refreshToken || !data.expires_in) {
    throw new Error("Justworks token response is missing fields");
  }
  return {
    accessToken: data.access_token,
    refreshToken,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
}

export class JustworksPartnerClient implements JustworksReadClient {
  private config: Config;
  private tokenStore: TokenStore;
  private logger: Logger;

  constructor(config: Config, tokenStore: TokenStore, logger: Logger) {
    this.config = config;
    this.tokenStore = tokenStore;
    this.logger = logger;
  }

  private async refresh(refreshToken: string): Promise<StoredTokens> {
    this.logger.info("Refreshing Justworks access token");
    const tokens = await requestTokens(this.config, {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    await this.tokenStore.save(tokens);
    return tokens;
  }

  private get(path: string, accessToken: string): Promise<Response> {
    return fetchWithRetry(
      `${this.config.jwBaseUrl}${path}`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
      },
      this.logger,
      "Justworks API",
    );
  }

  /** GET with a valid token; a 401 (token revoked early) refreshes once and retries. */
  private async request<T>(path: string): Promise<T> {
    let tokens = await this.tokenStore.load();
    if (tokens === null) {
      throw new Error(
        "No tokens available — OAuth flow has not been completed",
      );
    }
    if (!this.tokenStore.isValid(tokens)) {
      tokens = await this.refresh(tokens.refreshToken);
    }
    let response = await this.get(path, tokens.accessToken);
    if (response.status === 401) {
      await response.body?.cancel();
      tokens = await this.refresh(tokens.refreshToken);
      response = await this.get(path, tokens.accessToken);
    }
    if (!response.ok) throw await httpError("Justworks API", response);
    return (await response.json()) as T;
  }

  /** Active and on-leave members (on-leave people keep their accounts). */
  async listCurrentMembers(): Promise<JustworksMember[]> {
    const statuses = ["ACTIVE", "ON_LEAVE"];
    // Keyed by id: a member whose status changes mid-paging must not be listed twice.
    const byId = new Map<string, JustworksMember>();
    for (const status of statuses) {
      let cursor: string | undefined;
      do {
        const params = new URLSearchParams({ employment_status: status });
        if (cursor) params.set("cursor", cursor);
        const page = await this.request<JustworksListResponse<JustworksMember>>(
          `/members?${params}`,
        );
        for (const member of page.data) {
          // Don't trust the filter alone: anyone else listed would never be suspended.
          if (statuses.includes(member.employment_status)) {
            byId.set(member.id, member);
          }
        }
        cursor = page.pagination.next_cursor;
      } while (cursor);
    }
    const members = [...byId.values()];
    this.logger.info("Fetched Justworks members", { count: members.length });
    return members;
  }

  getMember(id: string): Promise<JustworksMember> {
    return this.request<JustworksMember>(`/members/${encodeURIComponent(id)}`);
  }
}
