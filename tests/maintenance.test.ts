import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupWorkspace, pruneWorkspace, restoreWorkspace, verifyBackup } from "../src/maintenance.js";
import { ReviewStore } from "../src/review-store.js";

let root: string, data: string, archive: string, restored: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bot-backup-"));
  data = join(root, "data");
  archive = join(root, "backup");
  restored = join(root, "restored");
  mkdirSync(data);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("offline workspace maintenance", () => {
  it("restores committed WAL data and scoped JSON without overwriting an existing directory", () => {
    const review = new ReviewStore(join(data, "review.sqlite"));
    try {
      review.pause({ name: "Pat", workspace: "test" }, "books", true);
      writeFileSync(join(data, "seen-items.json.aa710"), '{"one":"2026-03-01"}');
      const manifest = backupWorkspace(data, archive);
      expect(manifest.files.map(file => file.name)).toEqual(["review.sqlite", "seen-items.json.aa710"]);
      expect(verifyBackup(archive)).toEqual(manifest);
      expect(() => restoreWorkspace(archive, data)).toThrow();
      expect(restoreWorkspace(archive, restored).restored).toBe(2);
      const copy = new ReviewStore(join(restored, "review.sqlite"));
      try {
        expect(copy.settings("test", "books").paused).toBe(true);
        expect(copy.list("test", "books").events).toHaveLength(1);
      } finally { copy.close(); }
      expect(readFileSync(join(restored, "seen-items.json.aa710"), "utf8")).toContain("2026-03-01");
    } finally { review.close(); }
  });

  it("rejects linked files, nested destinations and damaged backups before restore", () => {
    writeFileSync(join(data, "seen-items.json"), "{}");
    expect(() => backupWorkspace(data, join(data, "nested"))).toThrow(/outside/);
    symlinkSync(join(data, "seen-items.json"), join(data, "linked.json"));
    expect(() => backupWorkspace(data, archive)).toThrow(/regular/);
    rmSync(join(data, "linked.json"));
    backupWorkspace(data, archive);
    writeFileSync(join(archive, "seen-items.json"), '{"changed":true}');
    expect(() => restoreWorkspace(archive, restored)).toThrow(/Checksum/);
    expect(existsSync(restored)).toBe(false);
  });

  it("stops before backup or deletion while a worker has an active lease", () => {
    const db = new DatabaseSync(join(data, "operations.sqlite"));
    db.exec("CREATE TABLE leases(expires INTEGER); INSERT INTO leases VALUES (9999999999999)");
    db.close();
    expect(() => pruneWorkspace(data, 1, true)).toThrow(/active run/);
    expect(() => backupWorkspace(data, archive)).toThrow(/active run/);
    expect(existsSync(archive)).toBe(false);
  });

  it("previews expiration and retains unconfirmed work, recent receipts and active policies", () => {
    const review = new ReviewStore(join(data, "review.sqlite"));
    review.pause({ name: "Pat", workspace: "test" }, "books", true);
    review.close();
    const db = new DatabaseSync(join(data, "review.sqlite"));
    db.exec("UPDATE events SET created='2000-01-01'");
    db.close();
    const operational = new DatabaseSync(join(data, "operations.sqlite"));
    operational.exec(`
      CREATE TABLE leases(expires INTEGER);
      CREATE TABLE runs(id TEXT PRIMARY KEY, started TEXT, summary TEXT);
      CREATE TABLE messages(id TEXT PRIMARY KEY, run_id TEXT REFERENCES runs(id) ON DELETE CASCADE, completed INTEGER);
      CREATE TABLE receipts(message_id TEXT REFERENCES messages(id) ON DELETE CASCADE, status TEXT, updated TEXT);
      INSERT INTO runs VALUES ('done','2000-01-01','{}'),('pending','2000-01-01','{}'),('late','2000-01-01','{}');
      INSERT INTO messages VALUES ('a','done',1), ('b','pending',0), ('c','late',1);
      INSERT INTO receipts VALUES ('a','accepted','2000-01-01'), ('b','unknown','2000-01-01'), ('c','accepted','2999-01-01');
    `);
    operational.close();
    expect(pruneWorkspace(data, 30)).toMatchObject({ applied: false, events: 1, runs: 1 });
    expect(pruneWorkspace(data, 30, true)).toMatchObject({ applied: true, events: 1, runs: 1 });
    expect(pruneWorkspace(data, 30)).toMatchObject({ events: 0, runs: 0 });
    const after = new DatabaseSync(join(data, "operations.sqlite"));
    expect(after.prepare("SELECT COUNT(*) AS n FROM receipts").get()?.n).toBe(2);
    after.close();
    const retained = new ReviewStore(join(data, "review.sqlite"));
    expect(retained.settings("test","books").paused).toBe(true);
    retained.close();
  });
});
