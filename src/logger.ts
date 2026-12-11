/** Structured JSON logger outputting to stdout */

const write =
  (level: "info" | "warn" | "error") =>
  (message: string, data?: Record<string, unknown>): void => {
    // JSON.stringify drops `data` when it's undefined.
    console.log(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level,
        message,
        data,
      }),
    );
  };

export const logger = {
  info: write("info"),
  warn: write("warn"),
  error: write("error"),
};

export type Logger = typeof logger;
