import { isDeepStrictEqual } from "node:util";
import { AccessError } from "./access.js";
import { parseConfig } from "./config.js";
import { readCatalogue, replay, moneyInPence } from "./replay.js";
import type { BotConfig } from "./types.js";

export function catalogueRule(config: BotConfig, index: number) {
  const rule = config.rules[index];
  const source = config.sources.find((s) => s.id === rule?.source);
  const condition = rule?.all?.[0];
  if (
    source?.type !== "html" ||
    source.url !== "https://books.toscrape.com/catalogue/category/books/travel_2/index.html" ||
    rule.any?.length ||
    rule.all?.length !== 1 ||
    condition?.operator !== "<=" ||
    condition.field !== "price" ||
    typeof condition.value !== "number"
  )
    return;
  return { source, limit: condition.value };
}

// Only copy the numeric threshold. File-provided targets, credentials, schedules
// and templates cannot become part of a published profile.
export function importedPrice(config: BotConfig, yaml: string) {
  let incoming: BotConfig;
  try {
    incoming = parseConfig(yaml, true);
  } catch {
    throw new AccessError(400, "Check the imported YAML.");
  }
  const imported = catalogueRule(incoming, 0);
  if (!imported || incoming.rules.length !== 1 || incoming.sources.length !== 1)
    throw new AccessError(400, "Import a single exported travel book price ceiling.");
  const choices = config.rules.flatMap((_, index) => {
    const base = catalogueRule(config, index);
    if (
      !base ||
      base.source.itemSelector !== imported.source.itemSelector ||
      !isDeepStrictEqual(base.source.fields.price, imported.source.fields.price)
    )
      return [];
    return [index];
  });
  if (choices.length !== 1)
    throw new AccessError(409, "Select the example profile with one matching price ceiling.");
  return { rule: choices[0], clause: "all" as const, index: 0, value: imported.limit };
}

export function compareCatalogue(before: number, after: number) {
  let base: number, limit: number;
  try {
    base = moneyInPence(String(before));
    limit = moneyInPence(String(after));
  } catch {
    throw new AccessError(400, "Enter a non-negative GBP value with up to two decimal places.");
  }
  const { baseline, candidate, rows, fixtureHash } = replay(readCatalogue(), limit, base);
  return {
    baseline,
    candidate,
    fixtureHash,
    oldLimit: before,
    newLimit: after,
    gained: rows.filter((r) => r.selected && !r.baseline).map((r) => r.id),
    lost: rows.filter((r) => !r.selected && r.baseline).map((r) => r.id),
    retained: rows.filter((r) => r.selected && r.baseline).length,
  };
}
