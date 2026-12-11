/** One JSON record in one file: atomic owner-only writes; missing or incomplete reads as null. */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { logger } from "./logger.ts";

export class JsonFileStore<T extends object> {
  readonly path: string;
  private readonly required: (keyof T)[];

  constructor(path: string, required: (keyof T)[]) {
    this.path = path;
    this.required = required;
  }

  async load(): Promise<T | null> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const data = JSON.parse(text) as T;
    if (this.required.some((key) => !data[key])) {
      logger.warn("Stored file is missing required fields", {
        path: this.path,
      });
      return null;
    }
    return data;
  }

  async save(data: T): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    // Unique per save: two saves at once mustn't share a temp file.
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    await rename(tmp, this.path);
  }

  /** Already absent is fine; any other failure throws. */
  async clear(): Promise<void> {
    await rm(this.path, { force: true });
    logger.info("Cleared", { path: this.path });
  }
}
