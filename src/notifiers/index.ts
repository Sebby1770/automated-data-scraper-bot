import type { Alert, NotifierConfig } from "../types.js";
import { ConsoleNotifier } from "./console.js";
import { DiscordNotifier } from "./discord.js";
import { SlackNotifier } from "./slack.js";
import { TelegramNotifier } from "./telegram.js";
import { WebhookNotifier } from "./webhook.js";
import type { Notifier } from "./types.js";

export type TestableNotifierType = "discord" | "telegram" | "slack" | "webhook";

export function createNotifiers(configs: NotifierConfig[], consoleOutput?: (message: string) => void): Notifier[] {
  return configs.filter((config) => config.enabled !== false).map((config) => {
    if (config.type === "console") return new ConsoleNotifier(consoleOutput);
    if (config.type === "telegram") {
      const token = process.env[config.botTokenEnv ?? "TELEGRAM_BOT_TOKEN"];
      const chat = process.env[config.chatIdEnv ?? "TELEGRAM_CHAT_ID"];
      return token && chat ? new TelegramNotifier(token, chat) : missingCredentials(config.type);
    }

    const defaults = { discord: "DISCORD_WEBHOOK_URL", slack: "SLACK_WEBHOOK_URL", webhook: "WEBHOOK_URL" };
    const url = process.env[config.webhookUrlEnv ?? defaults[config.type]];
    if (!url) return missingCredentials(config.type);
    if (config.type === "discord") return new DiscordNotifier(url);
    if (config.type === "slack") return new SlackNotifier(url);
    return new WebhookNotifier(url);
  });
}

function missingCredentials(name: string): Notifier {
  const configurationError = "Missing credentials for " + name;
  return { name, configurationError, async send() { throw new Error(configurationError); } };
}

export function createTestNotifier(type: TestableNotifierType): Notifier {
  if (type === "discord") {
    const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
    if (!webhookUrl) {
      throw new Error("DISCORD_WEBHOOK_URL is not set");
    }
    return new DiscordNotifier(webhookUrl);
  }

  if (type === "telegram") {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (!token || !chatId) {
      throw new Error("TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set");
    }
    return new TelegramNotifier(token, chatId);
  }

  if (type === "webhook") {
    const webhookUrl = process.env.WEBHOOK_URL;
    if (!webhookUrl) {
      throw new Error("WEBHOOK_URL is not set");
    }
    return new WebhookNotifier(webhookUrl);
  }

  const webhookUrl = process.env.SLACK_WEBHOOK_URL;
  if (!webhookUrl) {
    throw new Error("SLACK_WEBHOOK_URL is not set");
  }
  return new SlackNotifier(webhookUrl);
}

export function createTestAlert(): Alert {
  const matchedAt = new Date().toISOString();

  return {
    id: "test-alert",
    ruleName: "dashboard-test",
    sourceId: "dashboard",
    sourceLabel: "Dashboard",
    title: "Scraper Bot test alert",
    message: "This is a test notification from the Scraper Bot dashboard.",
    matchedAt,
    item: {
      id: "test-item",
      sourceId: "dashboard",
      sourceLabel: "Dashboard",
      title: "Scraper Bot test alert",
      observedAt: matchedAt,
      data: {
        kind: "test"
      }
    }
  };
}

export async function sendTestNotification(type: TestableNotifierType): Promise<void> {
  const notifier = createTestNotifier(type);
  await notifier.send(createTestAlert());
}