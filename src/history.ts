/** Past syncs, kept on disk so a restart doesn't lose them. No field values: only who and what. */

import { JsonFileStore } from "./json_file.ts";
import type { SyncResult } from "./types/internal.ts";

export interface HistoryEntry {
  finishedAt: string;
  durationMs: number;
  dryRun: boolean;
  summary: SyncResult["summary"];
  /** Planned in a dry run, attempted otherwise. */
  changes: { type: string; email: string; fields?: string[] }[];
  errors: string[];
}

/** One line per error, naming the person when it was about one. */
export const errorLines = (result: SyncResult): string[] =>
  result.errors.map(({ action, error }) =>
    action
      ? `${action.type} ${"email" in action ? action.email : action.member.primaryEmail}: ${error}`
      : error,
  );

export function historyEntry(
  result: SyncResult,
  finishedAt: string,
  durationMs: number,
): HistoryEntry {
  return {
    finishedAt,
    durationMs,
    dryRun: result.dryRun,
    summary: result.summary,
    changes: result.actions.flatMap((a): HistoryEntry["changes"] =>
      a.type === "NO_CHANGE"
        ? []
        : a.type === "CREATE"
          ? [{ type: a.type, email: a.member.primaryEmail }]
          : a.type === "UPDATE"
            ? [{ type: a.type, email: a.email, fields: Object.keys(a.changes) }]
            : [{ type: a.type, email: a.email }],
    ),
    errors: errorLines(result),
  };
}

/** What makes two runs the same, ignoring when and how long. */
const sameRun = (a: HistoryEntry, b: HistoryEntry) =>
  JSON.stringify([a.dryRun, a.summary, a.changes, a.errors]) ===
  JSON.stringify([b.dryRun, b.summary, b.changes, b.errors]);

export class SyncHistory {
  private readonly store: JsonFileStore<{ entries: HistoryEntry[] }>;
  private readonly limit: number;
  private entries?: HistoryEntry[];

  constructor(path: string, limit = 100) {
    this.store = new JsonFileStore(path, ["entries"]);
    this.limit = limit;
  }

  /** Newest first, as loaded so far (call list() once at startup). */
  recent(): HistoryEntry[] {
    return [...(this.entries ?? [])].reverse();
  }

  /** Newest first. */
  async list(): Promise<HistoryEntry[]> {
    this.entries ??= (await this.store.load())?.entries ?? [];
    return [...this.entries].reverse();
  }

  /** Appends the run, unless it repeats the last one (a dry run every few minutes would). */
  async record(entry: HistoryEntry): Promise<void> {
    await this.list();
    const entries = this.entries ?? [];
    const last = entries.at(-1);
    if (last && sameRun(last, entry)) return;
    this.entries = [...entries, entry].slice(-this.limit);
    await this.store.save({ entries: this.entries });
  }
}
