import { MemoryStateStore } from "./memory.js";
import type { StateStore } from "./types.js";

export class UpstashRedisStateStore implements StateStore {
  constructor(
    private readonly restUrl: string,
    private readonly token: string,
    private readonly ttlSeconds: number,
    private readonly prefix = ""
  ) {}

  // Fetch every candidate in a single Redis command. This avoids racing a
  // concurrent writer between a simulation's existence and cooldown checks.
  async snapshotKeys(keys: string[]): Promise<StateStore> {
    const snapshot = new MemoryStateStore();
    if (!keys.length) return snapshot;
    const { result } = await this.request<{ result: unknown[] }>("", ["MGET", ...keys.map(key => this.prefix + key)]);
    if (!Array.isArray(result) || result.length !== keys.length) throw new Error("Invalid Redis snapshot.");
    for (const [i, value] of result.entries()) {
      if (typeof value === "string") await snapshot.mark(keys[i], value);
    }
    return snapshot;
  }

  async has(key: string): Promise<boolean> {
    const result = await this.request<{ result: unknown }>(`get/${encodeURIComponent(this.prefix + key)}`);
    return result.result !== null;
  }

  async mark(key: string): Promise<void> {
    await this.request(`set/${encodeURIComponent(this.prefix + key)}/${encodeURIComponent(new Date().toISOString())}?EX=${this.ttlSeconds}`);
  }

  async seenAt(key: string): Promise<string | undefined> {
    const result = await this.request<{ result: unknown }>(`get/${encodeURIComponent(this.prefix + key)}`);
    return typeof result.result === "string" ? result.result : undefined;
  }

  private async request<T = unknown>(path: string, command?: string[]): Promise<T> {
    const response = await fetch(`${this.restUrl.replace(/\/$/, "")}/${path}`, {
      redirect: "error", signal: AbortSignal.timeout(10000),
      ...(command ? { method: "POST", body: JSON.stringify(command) } : {}),
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(command ? { "content-type": "application/json" } : {})
      }
    });

    if (!response.ok) {
      throw new Error(`Upstash Redis request failed with ${response.status} ${response.statusText}`);
    }

    const payload = await response.json();
    if (!payload || typeof payload !== "object" || "error" in payload || !("result" in payload)) {
      throw new Error("Redis command failed.");
    }
    return payload as T;
  }
}
