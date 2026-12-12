import { timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { listConfigProfiles, type ConfigProfile } from "./config.js";

const account = z.object({
  token: z.string().trim().min(1),
  name: z.string().trim().min(1).max(100),
  workspace: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  role: z.enum(["viewer", "operator", "admin"]),
  profiles: z.array(z.string().min(1)).default(["config.example.yml"])
}).strict();

export interface DashboardUser {
  name: string;
  workspace: string;
  role: "viewer" | "operator" | "admin";
  profiles?: string[];
}

export class AccessError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function hosted() {
  return process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);
}

export function requireLiveStorage() {
  if (!process.env.VERCEL) return;
  const files = [process.env.OPERATIONS_FILE, process.env.PRICE_HISTORY_FILE, process.env.STATE_FILE];
  if (process.env.STATE_DRIVER === "memory" || files.some(file =>
    !file || !isAbsolute(file) || /^\/(?:tmp|var\/tmp)(?:\/|$)/.test(resolve(file)))) {
    throw new AccessError(409, "Live runs require persistent OPERATIONS_FILE, PRICE_HISTORY_FILE and STATE_FILE paths. Use a persistent Node installation or select a dry run.");
  }
}

function identities() {
  const admin: DashboardUser = { role: "admin", workspace: "default", name: "Administrator" };
  const users: Array<{ token: string; user: DashboardUser }> = [];
  const secret = process.env.DASHBOARD_SECRET?.trim();
  if (secret) users.push({ token: secret, user: admin });
  if (process.env.DASHBOARD_USERS) {
    try {
      const parsed = z.array(account).min(1).parse(JSON.parse(process.env.DASHBOARD_USERS));
      for (const { token, ...user } of parsed) {
        if (users.some(entry => entry.token === token)) throw new Error();
        users.push({ token, user });
      }
    } catch {
      throw new Error("Invalid DASHBOARD_USERS configuration or duplicate token.");
    }
  }
  if (!users.length && hosted()) {
    throw new Error("Configure DASHBOARD_SECRET or DASHBOARD_USERS before starting a hosted dashboard.");
  }
  return { admin, users };
}

export function authenticate(header?: string): DashboardUser | undefined {
  const { admin, users } = identities();
  if (!users.length) return admin;
  const provided = Buffer.from((header ?? "").replace(/^Bearer\s+/i, ""));
  return users.find(({ token }) => {
    const expected = Buffer.from(token);
    return provided.length === expected.length && timingSafeEqual(provided, expected);
  })?.user;
}

export function profilesFor(user: DashboardUser): ConfigProfile[] {
  return listConfigProfiles().filter(({ path }) => {
    if (user.profiles && !user.profiles.includes(path)) return false;
    // A linked file or directory must not escape the approved profile inventory.
    const full = resolve(path);
    return realpathSync(full) === full;
  });
}

export function profileFor(user: DashboardUser, requested?: unknown): string {
  const profiles = profilesFor(user);
  if (requested !== undefined && (typeof requested !== "string" || !requested.trim())) {
    throw new AccessError(400, "Choose a valid configuration profile.");
  }
  if (requested !== undefined) {
    const selected = profiles.find(profile => profile.id === requested);
    if (!selected) throw new AccessError(403, "Unknown or unavailable configuration profile.");
    return selected.id;
  }
  if (!user.profiles && process.env.CONFIG_PATH) {
    const configured = resolve(process.env.CONFIG_PATH);
    const selected = profiles.find(profile => resolve(profile.path) === configured);
    if (!selected) throw new AccessError(404, "Configured dashboard profile is unavailable.");
    return selected.id;
  }
  const selected = profiles.find(profile => profile.id === "config.yml") ?? profiles[0];
  if (!selected) throw new AccessError(404, "No configuration profiles are available.");
  return selected.id;
}
