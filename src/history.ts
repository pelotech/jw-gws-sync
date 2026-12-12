/** Past syncs, kept on disk so a restart doesn't lose them. No field values: only who and what. */

import { JsonFileStore } from "./json_file.ts";
import { logger } from "./logger.ts";
import type { SyncAction, SyncResult } from "./types/internal.ts";

/** Full syncs kept, newest last. */
export const HISTORY_LIMIT = 100;

/** The account an action is about. */
export const emailOf = (a: SyncAction) =>
  "email" in a ? a.email : a.member.primaryEmail;

export interface HistoryEntry {
  finishedAt: string;
  dryRun: boolean;
  summary: SyncResult["summary"];
  /** Planned in a dry run, applied otherwise. */
  changes: { type: string; email: string; fields?: string[] }[];
  errors: string[];
}

/** One line per error, naming the person when it was about one. */
export const errorLines = (result: SyncResult): string[] =>
  result.errors.map(({ action, error }) =>
    action ? `${action.type} ${emailOf(action)}: ${error}` : error,
  );

/** `UPDATE ann@example.com: jobTitle, manager` */
export const changeLine = (c: HistoryEntry["changes"][number]) =>
  `${c.type} ${c.email}${c.fields ? `: ${c.fields.join(", ")}` : ""}`;

export function historyEntry(
  result: SyncResult,
  finishedAt: string,
): HistoryEntry {
  return {
    finishedAt,
    dryRun: result.dryRun,
    summary: result.summary,
    changes: [
      ...result.actions.flatMap((a): HistoryEntry["changes"] =>
        a.type === "NO_CHANGE"
          ? []
          : [
              {
                type: a.type,
                email: emailOf(a),
                ...(a.type === "UPDATE" && { fields: Object.keys(a.changes) }),
              },
            ],
      ),
      ...(result.notices ?? []),
    ],
    errors: errorLines(result),
  };
}

/** What makes two runs the same, ignoring when. */
const sameRun = (a: HistoryEntry, b: HistoryEntry) =>
  JSON.stringify({ ...a, finishedAt: "" }) ===
  JSON.stringify({ ...b, finishedAt: "" });

export class SyncHistory {
  private readonly store: JsonFileStore<{ entries: HistoryEntry[] }>;
  private readonly limit: number;
  private entries: HistoryEntry[] = [];

  constructor(path: string, limit = HISTORY_LIMIT) {
    this.store = new JsonFileStore(path, ["entries"]);
    this.limit = limit;
  }

  /** Call once at startup. A file that can't be read starts a new history. */
  async load(): Promise<void> {
    try {
      this.entries = (await this.store.load())?.entries ?? [];
    } catch (err) {
      logger.warn("Sync history unreadable; starting a new one", {
        path: this.store.path,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Newest first. */
  recent(): HistoryEntry[] {
    return [...this.entries].reverse();
  }

  /** Appends the run, unless it repeats the last one (a dry run every few minutes would). */
  async record(entry: HistoryEntry): Promise<void> {
    const last = this.entries.at(-1);
    if (last && sameRun(last, entry)) return;
    this.entries = [...this.entries, entry].slice(-this.limit);
    await this.store.save({ entries: this.entries });
  }
}
