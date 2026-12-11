/** What the sync needs from Justworks; implemented by the Partner API client and the webapp bridge. */

import type { JustworksMember } from "../types/justworks.ts";

export interface JustworksReadClient {
  /** Active and on-leave members; terminated members are left out. */
  listCurrentMembers(): Promise<JustworksMember[]>;
  getMember(id: string): Promise<JustworksMember>;
}
