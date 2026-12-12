export const sources = {
  books: {
    heading: "Flag a book price",
    label: "Maximum price (GBP)",
    unit: "£",
    initial: "35",
    columns: ["Book", "Price"],
    field: "price",
    operator: "<=",
    ruleName: "Book within budget",
    rows: [
      ["The Long Coast", 42],
      ["Field Notes", 24.5],
      ["Crossing Lines", 35],
      ["A Map of Rain", 38.75],
    ],
    config: {
      id: "books",
      type: "html",
      label: "Travel books",
      url: "https://books.toscrape.com/catalogue/category/books/travel_2/index.html",
      itemSelector: "article.product_pod",
      idFields: ["title", "url"],
      fields: {
        title: { selector: "h3 a", attr: "title" },
        price: { selector: ".price_color", transform: "price" },
        url: { selector: "h3 a", attr: "href", transform: "absolute_url" },
      },
    },
  },
  news: {
    heading: "Find a headline",
    label: "Headline contains",
    unit: "",
    initial: "housing",
    columns: ["Headline", "Feed"],
    field: "title",
    operator: "contains",
    ruleName: "Headline keyword match",
    rows: [
      ["Local housing survey opens", "Housing"],
      ["Mortgage rates hold steady", "Housing"],
      ["New housing data published", "Housing"],
      ["Planning review begins", "Housing"],
    ],
    config: {
      id: "housing",
      type: "rss",
      label: "HousingWire",
      url: "https://www.housingwire.com/feed/",
    },
  },
  quotes: {
    heading: "Watch a closing price",
    label: "Minimum close (USD)",
    unit: "$",
    initial: "250",
    columns: ["Observation", "Close"],
    field: "close",
    operator: ">=",
    ruleName: "Closing price threshold",
    rows: [
      ["Monday", 244.13],
      ["Tuesday", 249.72],
      ["Wednesday", 251.2],
      ["Thursday", 252.37],
    ],
    config: {
      id: "quotes",
      type: "stooq",
      label: "TSLA quote",
      symbol: "tsla.us",
    },
  },
};

export const comparisons = {
  "<=": { label: "At or below", test: (actual, value) => actual <= value },
  ">=": { label: "At or above", test: (actual, value) => actual >= value },
  "<": { label: "Below", test: (actual, value) => actual < value },
  ">": { label: "Above", test: (actual, value) => actual > value },
  "==": { label: "Equal to", test: (actual, value) => actual === value },
  contains: {
    label: "Contains",
    test: (actual, value) => actual.includes(value),
  },
  not_contains: {
    label: "Does not contain",
    test: (actual, value) => !actual.includes(value),
  },
  starts_with: {
    label: "Starts with",
    test: (actual, value) => actual.startsWith(value),
  },
  ends_with: {
    label: "Ends with",
    test: (actual, value) => actual.endsWith(value),
  },
};

export const intervals = {
  300: "5 minutes",
  600: "10 minutes",
  1800: "30 minutes",
  3600: "1 hour",
};

export const destinations = {
  console: {
    label: "Terminal",
    config: { type: "console", enabled: true },
    env: "",
  },
  discord: {
    label: "Discord",
    config: {
      type: "discord",
      enabled: true,
      webhookUrlEnv: "DISCORD_WEBHOOK_URL",
    },
    env: "DISCORD_WEBHOOK_URL=your_webhook_url",
  },
  telegram: {
    label: "Telegram",
    config: {
      type: "telegram",
      enabled: true,
      botTokenEnv: "TELEGRAM_BOT_TOKEN",
      chatIdEnv: "TELEGRAM_CHAT_ID",
    },
    env: "TELEGRAM_BOT_TOKEN=your_bot_token\nTELEGRAM_CHAT_ID=your_chat_id",
  },
  slack: {
    label: "Slack",
    config: {
      type: "slack",
      enabled: true,
      webhookUrlEnv: "SLACK_WEBHOOK_URL",
    },
    env: "SLACK_WEBHOOK_URL=your_webhook_url",
  },
};

export function operatorsFor(id) {
  return sources[id].unit
    ? ["<=", ">=", "<", ">", "=="]
    : ["contains", "not_contains", "starts_with", "ends_with"];
}

export function defaultDraft(id) {
  return {
    value: sources[id].initial,
    operator: sources[id].operator,
    interval: "600",
    destination: "console",
  };
}

export function ruleValue(id, draft) {
  const text = draft.value.trim();
  if (!text) return null;
  if (!sources[id].unit) return text;
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function previewRows(id, draft, records = sources[id].rows) {
  const value = ruleValue(id, draft);
  return records.map(([name, observation]) => {
    const actual = sources[id].unit ? observation : name.toLowerCase();
    const expected = typeof value === "string" ? value.toLowerCase() : value;
    const match =
      value !== null && comparisons[draft.operator].test(actual, expected);
    return { name, observation, match };
  });
}

export function describeRule(id, draft) {
  const source = sources[id];
  const value = ruleValue(id, draft);
  if (value === null) return "Enter a value to preview your watch.";
  const amount = source.unit
    ? source.unit + value.toFixed(2)
    : "“" + value + "”";
  const field = source.unit ? source.columns[1].toLowerCase() : "headline";
  return (
    field[0].toUpperCase() +
    field.slice(1) +
    " " +
    comparisons[draft.operator].label.toLowerCase() +
    " " +
    amount
  );
}

export function createConfig(id, draft) {
  const source = sources[id];
  const value = ruleValue(id, draft);
  if (value === null)
    throw new Error("Enter a valid rule value before exporting.");
  return {
    settings: { runIntervalSeconds: Number(draft.interval) },
    sources: [source.config],
    rules: [
      {
        name: describeRule(id, draft),
        source: source.config.id,
        all: [{ field: source.field, operator: draft.operator, value }],
        message: source.unit
          ? "{{title}} · " + source.unit + "{{" + source.field + "}}"
          : "{{title}}",
      },
    ],
    notifiers: [destinations[draft.destination].config],
  };
}

// The configuration contains plain mappings, sequences and scalar values.
// Quote strings with JSON's escaping rules, which YAML also accepts.
export function toYaml(value, depth = 0) {
  const indent = "  ".repeat(depth);
  if (Array.isArray(value)) {
    return value
      .map((item) =>
        typeof item === "object"
          ? indent + "-\n" + toYaml(item, depth + 1)
          : indent + "- " + JSON.stringify(item),
      )
      .join("\n");
  }
  return Object.entries(value)
    .map(([key, item]) => {
      const prefix = indent + key + ":";
      return item !== null && typeof item === "object"
        ? prefix + "\n" + toYaml(item, depth + 1)
        : prefix + " " + JSON.stringify(item);
    })
    .join("\n");
}

export function restoreState(raw) {
  const state = {
    active: "books",
    drafts: Object.fromEntries(
      Object.keys(sources).map((id) => [id, defaultDraft(id)]),
    ),
  };
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    return state;
  }
  if (!saved || saved.version !== 1) return state;
  if (typeof saved.active === "string" && Object.hasOwn(sources, saved.active))
    state.active = saved.active;
  for (const id of Object.keys(sources)) {
    const draft = saved.drafts?.[id];
    if (!draft || typeof draft !== "object") continue;
    const target = state.drafts[id];
    if (typeof draft.value === "string" && draft.value.length <= 300)
      target.value = draft.value;
    if (operatorsFor(id).includes(draft.operator))
      target.operator = draft.operator;
    if (
      ["string", "number"].includes(typeof draft.interval) &&
      Object.hasOwn(intervals, draft.interval)
    )
      target.interval = String(draft.interval);
    if (
      typeof draft.destination === "string" &&
      Object.hasOwn(destinations, draft.destination)
    )
      target.destination = draft.destination;
  }
  return state;
}

export function csvCell(value) {
  // A quoted CSV field can still be evaluated as a formula by a spreadsheet.
  const formulaPrefix = /^[\s\p{Cc}\p{Cf}]*[=+@＝＋＠－-]/u;
  const text = typeof value === "string" && formulaPrefix.test(value)
    ? "'" + value
    : String(value);
  return '"' + text.replaceAll('"', '""') + '"';
}

export function resultsCsv(id, rows) {
  const source = sources[id];
  const data = [
    [source.columns[0], source.columns[1], "Currency", "Matched"],
    ...rows.map((row) => [
      row.name,
      row.observation,
      source.unit === "£" ? "GBP" : source.unit === "$" ? "USD" : "",
      row.match,
    ]),
  ];
  return data.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
