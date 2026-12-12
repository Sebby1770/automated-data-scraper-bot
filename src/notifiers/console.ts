import type { Alert } from "../types.js";
import type { Notifier } from "./types.js";

export class ConsoleNotifier implements Notifier {
  readonly name = "console";

  constructor(private readonly output: (message: string) => void = console.log) {}

  async send(alert: Alert): Promise<void> {
    const url = alert.url ? `\n${alert.url}` : "";
    this.output(`[alert:${alert.ruleName}] ${alert.message}${url}`);
  }
}
