import { createHash } from "node:crypto";
import {
  chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, readdirSync, realpathSync, rmSync, writeFileSync
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { ReviewStore } from "./review-store.js";

const manifestFile = "manifest.json";
const dataName = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:sqlite|db|json(?:\.[a-f0-9]+)?)$/;
const manifestSchema = z.object({
  version: z.literal(1),
  created: z.string().datetime(),
  files: z.array(z.object({
    name: z.string().regex(dataName).refine(name => name !== manifestFile),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().nonnegative()
  }).strict()).min(1)
}).strict();

function directory(path: string) {
  if (!lstatSync(path).isDirectory()) throw new Error("Expected a directory, not a symbolic link.");
  return realpathSync(path);
}

function filesIn(dir: string, backup = false) {
  const names = readdirSync(dir).sort();
  const files: string[] = [];
  for (const name of names) {
    if (!lstatSync(join(dir, name)).isFile()) throw new Error("Workspace must contain only regular files.");
    if (backup && name === manifestFile) continue;
    if (!backup && name === ".DS_Store") continue;
    const sidecar = name.match(/^(.+\.(?:sqlite|db))-(?:wal|shm|journal)$/);
    if (!backup && sidecar && names.includes(sidecar[1])) continue;
    if (name === manifestFile || !dataName.test(name)) throw new Error("Unexpected workspace file: " + name);
    files.push(name);
  }
  if (!files.length) throw new Error("No workspace files found.");
  return files;
}

function describeFile(dir: string, name: string) {
  const path = join(dir, name);
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  let bytes = 0;
  try {
    const buffer = Buffer.alloc(64 * 1024);
    let read;
    while ((read = readSync(fd, buffer, 0, buffer.length, null))) {
      hash.update(buffer.subarray(0, read));
      bytes += read;
    }
  } finally {
    closeSync(fd);
  }
  return { name, bytes, sha256: hash.digest("hex") };
}

function requireIdle(db: DatabaseSync) {
  if (db.prepare("SELECT 1 FROM leases WHERE expires>?").get(Date.now())) {
    throw new Error("An active run still holds a lease. Stop workers and retry.");
  }
}

function validateFile(path: string) {
  if (/\.(?:db|sqlite)$/.test(path)) {
    if (!lstatSync(path).size) throw new Error("Empty database.");
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const checks = db.prepare("PRAGMA integrity_check").all();
      if (checks.length !== 1 || checks[0].integrity_check !== "ok" || db.prepare("PRAGMA foreign_key_check").get()) {
        throw new Error("Database integrity check failed for " + basename(path));
      }
    } finally {
      db.close();
    }
  } else {
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (!data || typeof data !== "object") throw new Error("Invalid state file " + basename(path));
  }
}

// Reserve a new private directory exclusively. Never remove or merge into a pre-existing destination.
function createDestination<T>(source: string, path: string, populate: (dir: string) => T): T {
  const target = join(realpathSync(dirname(resolve(path))), basename(resolve(path)));
  if (target === source || target.startsWith(source + sep)) throw new Error("Choose a location outside the source.");
  mkdirSync(target, { mode: 0o700 });
  try {
    return populate(target);
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
}

export function verifyBackup(path: string) {
  const dir = directory(path);
  const files = filesIn(dir, true);
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(join(dir, manifestFile), "utf8")));
  if (files.length !== manifest.files.length || files.some((name, i) => manifest.files[i].name !== name)) {
    throw new Error("Backup inventory differs from its manifest.");
  }
  for (const file of manifest.files) {
    const actual = describeFile(dir, file.name);
    if (file.sha256 !== actual.sha256 || file.bytes !== actual.bytes) throw new Error("Checksum mismatch for " + file.name);
    validateFile(join(dir, file.name));
  }
  return manifest;
}

export function backupWorkspace(path: string, target: string) {
  const source = directory(path);
  const files = filesIn(source);
  return createDestination(source, target, dir => {
    const entries = files.map(name => {
      const from = join(source, name);
      const to = join(dir, name);
      validateFile(from);
      if (/\.(?:sqlite|db)$/.test(name)) {
        const db = new DatabaseSync(from, { readOnly: true });
        try {
          if (name === "operations.sqlite") requireIdle(db);
          // SQLite merges committed WAL pages into the independent output database.
          db.prepare("VACUUM INTO ?").run(to);
        } finally {
          db.close();
        }
      } else {
        copyFileSync(from, to, constants.COPYFILE_EXCL);
      }
      chmodSync(to, 0o600);
      return describeFile(dir, name);
    });
    const manifest = { version: 1, created: new Date().toISOString(), files: entries };
    writeFileSync(join(dir, manifestFile), JSON.stringify(manifest, null, 2), { mode: 0o600, flag: "wx" });
    return verifyBackup(dir);
  });
}

export function restoreWorkspace(path: string, target: string) {
  const source = directory(path);
  const manifest = verifyBackup(source);
  return createDestination(source, target, dir => {
    for (const file of manifest.files) {
      const to = join(dir, file.name);
      copyFileSync(join(source, file.name), to, constants.COPYFILE_EXCL);
      chmodSync(to, 0o600);
      if (describeFile(dir, file.name).sha256 !== file.sha256) throw new Error("Restored file failed verification.");
      validateFile(to);
    }
    return { restored: manifest.files.length, directory: dir };
  });
}

const oldRuns = `started < ? AND summary IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM messages WHERE run_id = runs.id AND completed = 0)
  AND NOT EXISTS (SELECT 1 FROM receipts r JOIN messages m ON r.message_id = m.id
    WHERE m.run_id = runs.id AND (r.status != 'accepted' OR r.updated >= ?))`;

export function pruneWorkspace(path: string, days: number, apply = false) {
  if (!Number.isInteger(days) || days < 1 || days > 36500) throw new Error("Set --days to an integer from 1 to 36500.");
  const dir = directory(path);
  const review = join(dir, "review.sqlite");
  const operations = join(dir, "operations.sqlite");
  const files = filesIn(dir);
  if (!files.includes("review.sqlite") && !files.includes("operations.sqlite")) {
    throw new Error("No default review or operations database found.");
  }
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  let cases = 0, events = 0, runs = 0;
  if (existsSync(review)) {
    const db = new DatabaseSync(review, { readOnly: true });
    try {
      cases = Number(db.prepare("SELECT COUNT(*) AS n FROM cases WHERE created<?").get(cutoff)?.n);
      events = Number(db.prepare("SELECT COUNT(*) AS n FROM events WHERE created<?").get(cutoff)?.n);
    } finally { db.close(); }
  }
  if (existsSync(operations)) {
    const db = new DatabaseSync(operations, { readOnly: !apply });
    try {
      requireIdle(db);
      if (apply) {
        db.exec("PRAGMA foreign_keys=ON");
        runs = Number(db.prepare("DELETE FROM runs WHERE " + oldRuns).run(cutoff, cutoff).changes);
      } else {
        runs = Number(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE " + oldRuns).get(cutoff, cutoff)?.n);
      }
    } finally { db.close(); }
  }
  if (apply && existsSync(review)) {
    const store = new ReviewStore(review);
    try {
      const deleted = store.expire(cutoff);
      cases = Number(deleted.cases);
      events = Number(deleted.events);
    } finally { store.close(); }
  }
  return { applied: apply, cutoff, cases, events, runs };
}

function run() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    data: { type: "string" }, from: { type: "string" }, to: { type: "string" },
    days: { type: "string" }, apply: { type: "boolean" }
  } });
  if (positionals.length === 1) {
    const [command] = positionals;
    const only = (...flags: string[]) => Object.keys(values).every(key => flags.includes(key));
    if (command === "backup" && values.to && only("data", "to")) return backupWorkspace(values.data ?? "data", values.to);
    if (command === "verify" && values.from && only("from")) return verifyBackup(values.from);
    if (command === "restore" && values.from && values.to && only("from", "to")) return restoreWorkspace(values.from, values.to);
    if (command === "prune" && values.days && only("data", "days", "apply")) {
      return pruneWorkspace(values.data ?? "data", Number(values.days), values.apply);
    }
  }
  throw new Error("Use backup --to DIR, verify --from DIR, restore --from DIR --to NEW_DIR or prune --days N [--apply].");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(run(), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Workspace maintenance failed.");
    process.exitCode = 1;
  }
}
