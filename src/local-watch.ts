import { existsSync, realpathSync } from "node:fs";
import { relative, sep } from "node:path";
import { loadConfig, resolveConfigPath } from "./config.js";
import { activeProfile, assertRunning, recordResult } from "./review-routes.js";
import { reviewPath, reviewStore } from "./review-store.js";
import { runOnce, watch } from "./runner.js";
import type { RunSummary } from "./types.js";
import { stableHash } from "./utils/hash.js";

// Local entry points use the dashboard's canonical profile ID, even with an
// absolute --config path or a working directory reached through a symlink.
export function localWatch(configPath: string | undefined, dryRun: boolean, actor: "CLI" | "Scheduler" | "MCP") {
  const resolved = resolveConfigPath(configPath);
  const profile = relative(realpathSync(process.cwd()), realpathSync(resolved)).split(sep).join("/");
  const workspace = process.env.WATCH_WORKSPACE ?? "default";
  const options = { workspace, profile, dryRun, includeAlerts: true };
  const readConfig = () => {
    const base = loadConfig(resolved);
    if (dryRun && !existsSync(reviewPath())) return { ...base, policyRevision: 0, policyHash: stableHash(base) };
    return activeProfile(workspace, profile, base);
  };
  const record = (summary: RunSummary) => {
    if (!dryRun && !summary.skipped) recordResult({ name: actor, workspace }, summary, profile);
  };
  return {
    readConfig,
    async run() {
      if (!dryRun) assertRunning(workspace, profile);
      const summary = await runOnce(readConfig(), {
        ...options, consoleOutput: actor === "MCP" ? console.error : undefined
      });
      record(summary);
      return summary;
    },
    async start() {
      await watch(readConfig(), {
        ...options,
        beforeRun: () => {
          if (!dryRun && reviewStore().settings(workspace, profile).paused) return undefined;
          return readConfig();
        }
      }, record);
    }
  };
}
