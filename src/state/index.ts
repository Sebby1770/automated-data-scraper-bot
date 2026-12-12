import { FileStateStore } from "./file.js";
import { MemoryStateStore } from "./memory.js";
import type { StateStore } from "./types.js";
import { UpstashRedisStateStore } from "./upstash.js";

const memoryStores = new Map<string, MemoryStateStore>();

export function createStateStore(ttlDays: number, scope = ""): StateStore {
  const driver = process.env.STATE_DRIVER ?? "auto";
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const ttlSeconds = ttlDays * 24 * 60 * 60;

  if ((driver === "auto" || driver === "redis") && redisUrl && redisToken) {
    return new UpstashRedisStateStore(redisUrl, redisToken, ttlSeconds, scope);
  }

  if (driver === "memory") {
    const key = scope + ":" + ttlDays;
    const store = memoryStores.get(key) ?? new MemoryStateStore(ttlDays);
    memoryStores.set(key, store);
    return store;
  }

  const file = process.env.STATE_FILE ?? "data/seen-items.json";
  return new FileStateStore(scope ? file + "." + scope : file, ttlDays);
}

export type { StateStore } from "./types.js";
