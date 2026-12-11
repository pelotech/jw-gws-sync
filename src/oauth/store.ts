/** Justworks OAuth tokens on the data volume */

import { JsonFileStore } from "../json_file.ts";

export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // Unix timestamp ms
}

const EXPIRY_BUFFER_MS = 5 * 60 * 1000;

export class TokenStore extends JsonFileStore<StoredTokens> {
  constructor(path: string) {
    super(path, ["accessToken", "refreshToken", "expiresAt"]);
  }

  /** The access token is usable for at least five more minutes. */
  isValid(tokens: StoredTokens): boolean {
    return Date.now() < tokens.expiresAt - EXPIRY_BUFFER_MS;
  }
}
