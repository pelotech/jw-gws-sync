/** A captured Justworks webapp session on the data volume (bridge mode) */

import { JsonFileStore } from "../json_file.ts";

export interface WebappSession {
  cookie: string;
  csrfToken: string;
  companyId: string;
  /** Unix ms of the most recent save, set by save(). */
  savedAt?: number;
}

export class WebappSessionStore extends JsonFileStore<WebappSession> {
  constructor(path: string) {
    super(path, ["cookie", "csrfToken", "companyId"]);
  }

  override save(session: WebappSession): Promise<void> {
    return super.save({ ...session, savedAt: Date.now() });
  }
}
