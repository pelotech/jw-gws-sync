/**
 * Shared types for Justworks read clients.
 *
 * Two implementations satisfy this interface:
 * - JustworksPartnerClient — OAuth 2.0 Partner API
 * - JustworksWebappClient  — session-cookie bridge to the webapp API
 *
 * The sync orchestrator depends on this interface, not on either concrete class.
 */

import type { JustworksMember } from "../types/justworks.ts";

export interface JustworksReadClient {
  /** List all active members, handling pagination internally. */
  listActiveMembers(): Promise<JustworksMember[]>;
  /** Fetch a single member by ID. */
  getMember(id: string): Promise<JustworksMember>;
}
