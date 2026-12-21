const currencies = new Set(["GBP", "AUD", "USD", "EUR"]);
const formats = new Map();

const text = (value) => (typeof value === "string" ? value.trim() : "");
const validCost = (value) => Number.isSafeInteger(value) && value >= 0;
const positiveCount = (value) => Number.isSafeInteger(value) && value > 0;

// Convert decimal digits directly to minor units. Rounding a floating-point
// price would turn a malformed input into what looks like financial evidence.
export function parseMoney(value) {
  const digits = text(value);
  if (!/^\d+(?:\.\d{1,2})?$/.test(digits)) return null;
  const [whole, fraction = ""] = digits.split(".");
  const minor = Number(whole + fraction.padEnd(2, "0"));
  return validCost(minor) ? minor : null;
}

export function formatMoney(minor, currency) {
  const code = text(currency).toUpperCase();
  if (!Number.isSafeInteger(minor) || !currencies.has(code)) return "—";
  if (!formats.has(code)) {
    formats.set(code, new Intl.NumberFormat("en-GB", { style: "currency", currency: code }));
  }
  // Preserve exact cents even at the upper end of the safe integer range.
  // Truncation keeps the negative sign for a loss of less than one unit.
  const whole = minor === 0 ? 0 : Math.trunc(minor / 100);
  const fraction = String(Math.abs(minor) % 100).padStart(2, "0");
  return formats
    .get(code)
    .formatToParts(whole)
    .map((part) => (part.type === "fraction" ? fraction : part.value))
    .join("");
}

function priceQuote(quote, quantity, label, issues) {
  if (!quote || typeof quote !== "object" || Array.isArray(quote)) {
    issues.add(label + " quote is missing.");
    return { packs: null, total: null };
  }
  if (quote.available !== true) issues.add(label + " availability must be confirmed.");
  return priceTerms(quote, quantity, label, issues);
}

function priceTerms({ unit, freight, pack = 1 }, quantity, label, issues) {
  if (!positiveCount(pack)) issues.add(label + " pack size must be a positive whole number.");
  if (!validCost(unit)) issues.add(label + " pack price is missing or invalid.");
  if (!validCost(freight)) issues.add(label + " freight is missing or invalid.");
  if (!positiveCount(quantity) || !positiveCount(pack)) return { packs: null, total: null };

  // A supplier sells complete packs. Never charge fractional packs and never
  // add freight more than once, regardless of the number of packs purchased.
  const packs = Number((BigInt(quantity) - 1n) / BigInt(pack) + 1n);
  if (!validCost(unit) || !validCost(freight)) return { packs, total: null };
  const total = packs * unit + freight;
  if (!validCost(total)) {
    issues.add(label + " delivered cost exceeds the supported range.");
    return { packs, total: null };
  }
  return { packs, total };
}

// Price one line independently so a supplier comparison can check the stock
// required for the rounded pack count before choosing between alternatives.
export function quoteCost(terms, quantity) {
  const issues = new Set();
  if (!positiveCount(quantity)) issues.add("Quantity must be a positive whole number.");
  const currency = text(terms?.currency).toUpperCase();
  if (!currencies.has(currency)) issues.add("Use AUD, EUR, GBP or USD.");
  const cost = priceTerms(terms ?? {}, quantity, "Quote", issues);
  return { ...cost, issues: [...issues] };
}

export function calculateOutcome(input) {
  const { quantity, baseline, offer, invoiceTotal = null, cancelled = false } = input ?? {};
  const issues = new Set();
  if (!positiveCount(quantity)) issues.add("Quantity must be a positive whole number.");
  if (typeof cancelled !== "boolean") issues.add("Cancellation status is invalid.");
  if (invoiceTotal !== null && !validCost(invoiceTotal)) issues.add("Invoice total is invalid.");

  const first = text(baseline?.product);
  const second = text(offer?.product);
  if (!first || !second) issues.add("Both quotes need a product code.");
  else if (first !== second) issues.add("Product codes differ. Check the edition or variant.");

  const code = text(baseline?.currency).toUpperCase();
  const other = text(offer?.currency).toUpperCase();
  const currency = code === other && currencies.has(code) ? code : "";
  if (!currencies.has(code) || !currencies.has(other)) {
    issues.add("Both quotes need a supported currency.");
  } else if (code !== other) {
    issues.add("Currencies differ. Compare quotes in one currency.");
  }

  const a = priceQuote(baseline, quantity, "Baseline", issues);
  const b = priceQuote(offer, quantity, "Offer", issues);
  // A closed line must leave the outstanding evidence queue, even when
  // cancelled before its delivery costs could be confirmed.
  const status =
    cancelled === true
      ? "cancelled"
      : issues.size
        ? "held"
        : invoiceTotal === null
          ? "estimated"
          : "verified";
  return {
    status,
    currency,
    baselineTotal: a.total,
    offerTotal: b.total,
    baselinePacks: a.packs,
    offerPacks: b.packs,
    estimated: status === "estimated" || status === "verified" ? a.total - b.total : null,
    verified: status === "verified" ? a.total - invoiceTotal : null,
    issues: [...issues],
  };
}
