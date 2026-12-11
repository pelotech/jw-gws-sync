/**
 * Which one-off emails (first day, last day) were sent, so a sync or a
 * restart doesn't repeat them. Each key ends with the day it's about and is
 * dropped once that day has passed.
 */

import { JsonFileStore } from "./json_file.ts";
import { logger } from "./logger.ts";

export class SentNotices {
  private readonly store?: JsonFileStore<{ sent: string[] }>;
  /** In memory first: a failed save still stops repeats until a restart. */
  private sent = new Set<string>();

  /** Without a path, kept in memory only. */
  constructor(path?: string) {
    if (path) this.store = new JsonFileStore(path, ["sent"]);
  }

  /** Call once at startup. A file that can't be read starts empty. */
  async load(): Promise<void> {
    try {
      this.sent = new Set((await this.store?.load())?.sent);
    } catch (err) {
      logger.warn("Sent notices unreadable; starting empty", {
        path: this.store?.path,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  has(key: string): boolean {
    return this.sent.has(key);
  }

  async add(key: string): Promise<void> {
    const yesterday = new Date(Date.now() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    this.sent = new Set(
      [...this.sent].filter((k) => k.slice(-10) >= yesterday),
    ).add(key);
    try {
      await this.store?.save({ sent: [...this.sent] });
    } catch (err) {
      logger.error("Saving sent notices failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
