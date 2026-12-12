import type { StateStore } from "./types.js";

export class MemoryStateStore implements StateStore {
  private readonly seen = new Map<string, string>();

  constructor(private readonly ttlDays = Infinity) {}

  snapshot(): StateStore {
    const snapshot = new MemoryStateStore(this.ttlDays);
    for (const [id, timestamp] of this.seen) snapshot.seen.set(id, timestamp);
    return snapshot;
  }

  async has(key: string): Promise<boolean> {
    const timestamp = this.seen.get(key);
    return timestamp !== undefined && Date.parse(timestamp) >= Date.now() - this.ttlDays * 86400000;
  }

  async prune(): Promise<void> {
    const cutoff = Date.now() - this.ttlDays * 86400000;
    for (const [key, timestamp] of this.seen) {
      if (Date.parse(timestamp) < cutoff) this.seen.delete(key);
    }
  }

  async mark(key: string, timestamp = new Date().toISOString()): Promise<void> {
    this.seen.set(key, timestamp);
  }

  async seenAt(key: string): Promise<string | undefined> {
    return this.seen.get(key);
  }
}
