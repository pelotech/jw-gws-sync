/** Periodic full syncs */

import type { Logger } from "./logger.ts";
import type { SyncOrchestrator } from "./sync.ts";

export interface SchedulerHandle {
  stop: () => void;
}

/** Run a full sync now and then every `intervalMinutes`, skipping a tick while one is still running. */
export function startScheduler(
  syncOrchestrator: SyncOrchestrator,
  intervalMinutes: number,
  logger: Logger,
): SchedulerHandle {
  let syncing = false;

  async function runSync(): Promise<void> {
    if (syncing) {
      logger.warn("Skipping scheduled sync: previous sync still running");
      return;
    }
    syncing = true;
    const startTime = Date.now();
    logger.info("Scheduled sync starting");
    // fullSync reports failures in result.errors rather than throwing.
    const result = await syncOrchestrator.fullSync().finally(() => {
      syncing = false;
    });
    logger.info("Scheduled sync completed", {
      durationMs: Date.now() - startTime,
      dryRun: result.dryRun,
      ...result.summary,
    });
  }

  runSync();
  const intervalId = setInterval(runSync, intervalMinutes * 60 * 1000);
  logger.info("Scheduler started", { intervalMinutes });

  return {
    stop: () => {
      clearInterval(intervalId);
      logger.info("Scheduler stopped");
    },
  };
}
