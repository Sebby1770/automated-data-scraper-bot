import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { StateStore } from "./types.js";

type StateSnapshot = Record<string, string>;

export class FileStateStore implements StateStore {
  private state: StateSnapshot | undefined;

  constructor(
    private readonly filePath = process.env.STATE_FILE ?? "data/seen-items.json",
    private readonly ttlDays = 30
  ) {}

  snapshot(): StateStore {
    const copy = new FileStateStore(this.filePath, this.ttlDays);
    copy.state = { ...this.load() };
    return { has: copy.has.bind(copy), seenAt: copy.seenAt.bind(copy), mark: async () => {
      throw new Error("Simulation state is read-only.");
    } };
  }

  async has(key: string): Promise<boolean> {
    const state = this.load();
    const timestamp = state[key];
    return timestamp !== undefined && Date.parse(timestamp) >= Date.now() - this.ttlDays * 86400000;
  }

  async mark(key: string): Promise<void> {
    const state = this.load();
    state[key] = new Date().toISOString();
    this.persist();
  }

  async seenAt(key: string): Promise<string | undefined> {
    return this.load()[key];
  }

  async prune(): Promise<void> {
    const state = this.load();
    const cutoff = Date.now() - this.ttlDays * 24 * 60 * 60 * 1000;

    for (const [key, value] of Object.entries(state)) {
      if (new Date(value).getTime() < cutoff) {
        delete state[key];
      }
    }

    this.persist();
  }

  private load(): StateSnapshot {
    if (this.state) {
      return this.state;
    }

    const absolutePath = resolve(process.cwd(), this.filePath);
    try {
      this.state = JSON.parse(readFileSync(absolutePath, "utf8")) as StateSnapshot;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.state = {};
    }

    return this.state;
  }

  private persist(): void {
    const absolutePath = resolve(process.cwd(), this.filePath);
    mkdirSync(dirname(absolutePath), { recursive: true });
    const temporary = absolutePath + "." + process.pid + ".tmp";
    writeFileSync(temporary, JSON.stringify(this.state ?? {}, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, absolutePath);
  }
}
