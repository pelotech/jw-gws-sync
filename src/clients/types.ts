/** What the sync needs from Justworks; implemented by the Partner API client and the webapp bridge. */

import type { JustworksMember } from "../types/justworks.ts";

export interface JustworksReadClient {
  /** Current members; the webapp also lists leavers until Justworks moves them, as TERMINATED once past their last day. */
  listCurrentMembers(): Promise<JustworksMember[]>;
  getMember(id: string): Promise<JustworksMember>;
}
