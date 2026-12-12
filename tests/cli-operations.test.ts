import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { ReviewStore } from "../src/review-store.js";

it("connects CLI runs to the workspace revision and honors a pause without writing simulation state", () => {
  const cwd = mkdtempSync(join(tmpdir(), "cli-review-"));
  const filename = join(cwd, "config.yml");
  const file = join(cwd, "review.sqlite");
  const user = { name: "Editor", workspace: "team" };
  const profile = "config.yml";
  const script = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  const mockFetch = "globalThis.fetch=async()=>new Response('<article><b>Notebook</b><i>27</i></article>')";
  const invoke = (...args: string[]) => spawnSync(process.execPath, [
    "--import", import.meta.resolve("tsx"), "--import", "data:text/javascript," + encodeURIComponent(mockFetch),
    script, "run", "--config", filename, ...args
  ], {
    cwd, encoding: "utf8", timeout: 10000, env: {
      WATCH_WORKSPACE: user.workspace, REVIEW_FILE: file, STATE_DRIVER: "file", PATH: process.env.PATH
    }
  });
  let store: ReviewStore | undefined;
  try {
    writeFileSync(filename, JSON.stringify({
      sources: [{ id: "books", type: "html", url: "https://example.org", itemSelector: "article",
        fields: { title: { selector: "b" }, price: { selector: "i", transform: "price" } } }],
      rules: [{ name: "deal", source: "books", all: [{ field: "price", operator: "<", value: 20 }] }]
    }));
    const dry = invoke("--dry-run");
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout).toContain("matches=0");
    expect(readdirSync(cwd)).toEqual(["config.yml"]);
    store = new ReviewStore(file);
    const config = loadConfig(filename);
    const draft = store.draft(user, profile, config, { rule: 0, clause: "all", index: 0, value: 30, reason: "Broaden" });
    store.activate(user, profile, config, draft, 0, "Approved");
    const live = invoke();
    expect(live.status, live.stderr).toBe(0);
    expect(live.stdout).toContain("matches=1");
    expect(store.list(user.workspace, profile).cases).toHaveLength(1);
    expect(store.list(user.workspace,profile).cases[0]).toMatchObject({
      revision:draft,conditions:[{group:"all",field:"price",operator:"<",threshold:30,matched:true}]
    });
    expect(store.list("default", profile).cases).toHaveLength(0);
    store.pause(user, profile, true);
    const paused = invoke();
    expect(paused.status).toBe(1);
    expect(paused.stderr).toContain("paused");
    const simulated = invoke("--dry-run");
    expect(simulated.status, simulated.stderr).toBe(0);
    expect(simulated.stdout).toContain("matches=1, alerts=0");
    expect(store.list(user.workspace, profile).cases).toHaveLength(1);
  } finally {
    store?.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30_000);
