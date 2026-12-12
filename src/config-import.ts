import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { AccessError, profilesFor, type DashboardUser } from "./access.js";
import { loadConfig, parseConfig } from "./config.js";
import { summarizeConfig, runDashboardScrape } from "./dashboard.js";
import type { BotConfig, SourceConfig } from "./types.js";

// The browser can change rules and thresholds, but cannot grant itself new
// network targets, credentials or a more privileged extraction policy.
function matchesApproved(source: SourceConfig, approved: SourceConfig): boolean {
  if (source.type === "stooq") return approved.type === "stooq" && source.symbol === approved.symbol;
  if (approved.type === "stooq" || source.url !== approved.url) return false;
  if (source.type === "rss") return approved.type === "rss";
  if (source.type === "html" && approved.type === "html") {
    if (source.itemSelector !== approved.itemSelector || (source.baseUrl && source.baseUrl !== approved.baseUrl)) return false;
  } else if (source.type === "json" && approved.type === "json") {
    if (source.itemsPath !== approved.itemsPath) return false;
  } else return false;
  return Object.entries(source.fields).every(([field, spec]) =>
    Object.hasOwn(approved.fields, field) && isDeepStrictEqual(approved.fields[field], spec));
}

function validateImport(yaml: string): BotConfig {
  try {
    const config = parseConfig(yaml, true);
    if (config.sources.length > 10 || config.rules.length > 50) {
      throw new AccessError(400, "Preview up to ten sources and fifty rules at a time.");
    }
    for (const rule of config.rules) {
      if ([...(rule.all ?? []), ...(rule.any ?? [])].some(condition => condition.operator === "regex")) {
        throw new AccessError(400, "Regular expressions require a server-approved profile.");
      }
    }
    // Never let submitted environment variable names probe the host.
    for (const notifier of config.notifiers) {
      if (notifier.type === "console") continue;
      if (notifier.type === "telegram") {
        if (notifier.botTokenEnv === "TELEGRAM_BOT_TOKEN" && notifier.chatIdEnv === "TELEGRAM_CHAT_ID") continue;
      } else if (notifier.webhookUrlEnv === (notifier.type === "webhook" ? "WEBHOOK_URL" : notifier.type.toUpperCase() + "_WEBHOOK_URL")) continue;
      throw new AccessError(400, "Custom credential references require a server-approved profile.");
    }
    return config;
  } catch (error) {
    if (error instanceof AccessError) throw error;
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      throw new AccessError(400, "Check the configuration field " + issue.path.join(".") + ".");
    }
    throw new AccessError(400, "Invalid or unsupported YAML. Check the fields, source IDs and rule references.");
  }
}

export async function importConfig(user: DashboardUser, body: unknown) {
  const request = z.object({ yaml: z.string().min(1).max(65536), dryRun: z.boolean().default(false) }).strict().parse(body);
  const config = validateImport(request.yaml);
  const approved = profilesFor(user).flatMap(profile => {
    try { return loadConfig(profile.path).sources; } catch { return []; }
  });
  const canRun = user.role !== "viewer" && config.sources.every(source =>
    approved.some(candidate => matchesApproved(source, candidate)));
  const reason = canRun ? undefined : user.role === "viewer"
    ? "An operator must run this preview."
    : "Only sources and field mappings in an approved profile can run.";
  const preview = { config: summarizeConfig(config, "Imported YAML"), canRun, reason };
  if (!request.dryRun) return preview;
  if (!canRun) throw new AccessError(403, reason!);
  config.settings.userAgent = "AutomatedDataScraperBot/1.0 (dashboard preview)";
  config.settings.requestTimeoutMs = Math.min(config.settings.requestTimeoutMs, 12_000);
  config.settings.maxConcurrency = Math.min(config.settings.maxConcurrency, 3);
  config.notifiers = [];
  const { summary } = await runDashboardScrape({
    config, configPath: "import-preview", workspace: user.workspace, dryRun: true
  });
  return { ...preview, summary };
}
