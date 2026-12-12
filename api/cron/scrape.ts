import "dotenv/config";
import { profileFor, requireLiveStorage, AccessError, type DashboardUser } from "../../src/access.js";
import { activeProfile, assertRunning, recordResult } from "../../src/review-routes.js";
import { loadConfig } from "../../src/config.js";
import { runOnce } from "../../src/runner.js";

interface VercelRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
}

interface VercelResponse {
  status(code: number): VercelResponse;
  json(payload: unknown): void;
  send(payload: unknown): void;
}

export default async function handler(request: VercelRequest, response: VercelResponse): Promise<void> {
  if (request.method && request.method !== "GET") {
    response.status(405).json({ ok: false, error: "Method not allowed" });
    return;
  }

  const expectedSecret = process.env.CRON_SECRET;
  const authorization = readHeader(request, "authorization");

  if (!expectedSecret || authorization !== "Bearer " + expectedSecret) {
    response.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  try {
    requireLiveStorage();
    const actor: DashboardUser = { workspace: "default", role: "operator", name: "Scheduler" };
    const profile = profileFor(actor);
    const config = activeProfile(actor.workspace, profile, loadConfig(profile));
    assertRunning(actor.workspace, profile);
    const slot = Math.floor(Date.now() / (config.settings.runIntervalSeconds * 1000));
    const summary = await runOnce(config, {
      workspace: actor.workspace, profile, requestId: "cron-" + slot, includeAlerts: true
    });
    await recordResult(actor, summary, profile);
    response.status(summary.errors.length > 0 ? 207 : 200).json({
      ok: summary.errors.length === 0,
      summary: { itemCount: summary.itemCount, matchedCount: summary.matchedCount, errors: summary.errors.length }
    });
  } catch (error) {
    if (error instanceof AccessError) {
      response.status(error.status).json({ ok: false, error: error.message });
      return;
    }
    response.status(500).json({ ok: false, error: "Scheduled run failed." });
  }
}

function readHeader(request: VercelRequest, name: string): string | undefined {
  const value = request.headers[name] ?? request.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}
