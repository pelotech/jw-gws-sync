/** Structured JSON logger outputting to stdout; the latest lines stay in memory for the admin page */

export interface LogEntry {
  timestamp: string;
  level: "info" | "warn" | "error";
  message: string;
  data?: Record<string, unknown>;
}

const KEEP = 200;
const recent: LogEntry[] = [];

/** The latest log lines, oldest first. */
export const recentLogs = (): readonly LogEntry[] => recent;

const write =
  (level: LogEntry["level"]) =>
  (message: string, data?: Record<string, unknown>): void => {
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      data,
    };
    recent.push(entry);
    if (recent.length > KEEP) recent.shift();
    // JSON.stringify drops `data` when it's undefined.
    console.log(JSON.stringify(entry));
  };

export const logger = {
  info: write("info"),
  warn: write("warn"),
  error: write("error"),
};

export type Logger = typeof logger;
