/** Which one-off emails (first day, last day) were sent, so a sync or a restart doesn't repeat them. */

import { JsonFileStore } from "./json_file.ts";
import { logger } from "./logger.ts";

/** Kept long enough to outlast any notice window. */
const KEEP_MS = 120 * 86_400_000;

export class SentNotices {
  private readonly store?: JsonFileStore<{ sent: Record<string, string> }>;
  /** Key → when it was sent (ISO). In memory first: a failed save still stops repeats until a restart. */
  private sent: Record<string, string> = {};

  /** Without a path, kept in memory only. */
  constructor(path?: string) {
    if (path) this.store = new JsonFileStore(path, ["sent"]);
  }

  /** Call once at startup. A file that can't be read starts empty. */
  async load(): Promise<void> {
    try {
      this.sent = (await this.store?.load())?.sent ?? {};
    } catch (err) {
      logger.warn("Sent notices unreadable; starting empty", {
        path: this.store?.path,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  has(key: string): boolean {
    return key in this.sent;
  }

  async add(key: string): Promise<void> {
    const cutoff = new Date(Date.now() - KEEP_MS).toISOString();
    this.sent = Object.fromEntries(
      Object.entries(this.sent).filter(([, at]) => at >= cutoff),
    );
    this.sent[key] = new Date().toISOString();
    try {
      await this.store?.save({ sent: this.sent });
    } catch (err) {
      logger.error("Saving sent notices failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
