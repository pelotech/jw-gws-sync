/** Persistence for a captured Justworks webapp session (bridge mode). */

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { logger } from "../logger.ts";

export interface WebappSession {
  cookie: string;
  csrfToken: string;
  companyId: string;
  /** Unix ms of most recent save, set by save(). */
  savedAt?: number;
}

export class WebappSessionStore {
  private readonly storagePath: string;

  constructor(storagePath: string) {
    this.storagePath = storagePath;
  }

  async load(): Promise<WebappSession | null> {
    try {
      const data = await readFile(this.storagePath, "utf8");
      const parsed = JSON.parse(data) as WebappSession;
      if (!parsed.cookie || !parsed.csrfToken || !parsed.companyId) {
        logger.warn(
          "Webapp session file exists but is missing required fields",
          {
            path: this.storagePath,
          },
        );
        return null;
      }
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      logger.error("Failed to load webapp session", {
        path: this.storagePath,
        error: String(error),
      });
      return null;
    }
  }

  async save(session: WebappSession): Promise<void> {
    if (!session.cookie) throw new Error("cookie is required");
    if (!session.csrfToken) throw new Error("csrfToken is required");
    if (!session.companyId) throw new Error("companyId is required");

    const dir = this.storagePath.substring(
      0,
      this.storagePath.lastIndexOf("/"),
    );
    if (dir) {
      await mkdir(dir, { recursive: true });
    }

    const payload: WebappSession = {
      cookie: session.cookie,
      csrfToken: session.csrfToken,
      companyId: session.companyId,
      savedAt: Date.now(),
    };

    const tmpPath = `${this.storagePath}.tmp`;
    await writeFile(tmpPath, JSON.stringify(payload, null, 2), {
      mode: 0o600,
    });
    await rename(tmpPath, this.storagePath);

    logger.info("Webapp session saved", { path: this.storagePath });
  }

  async clear(): Promise<void> {
    try {
      await rm(this.storagePath);
      logger.info("Webapp session cleared", { path: this.storagePath });
    } catch (error) {
      if (!((error as NodeJS.ErrnoException).code === "ENOENT")) {
        logger.error("Failed to clear webapp session", {
          path: this.storagePath,
          error: String(error),
        });
      }
    }
  }

  async hasSession(): Promise<boolean> {
    return (await this.load()) !== null;
  }
}
