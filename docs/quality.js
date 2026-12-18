// Keep labels safe for logs and reports. Never interpolate extracted values.
function label(path) {
  return /^[\p{L}\p{N}_. -]{1,128}$/u.test(path) ? path : "configured field";
}

// Match the runner's data-first field resolution. Once the first segment is
// found in data, a missing child must not fall back to the item envelope.
function own(record, key) {
  return record && typeof record === "object" && Object.hasOwn(record, key) ? record[key] : undefined;
}

function fieldReader(path) {
  const parts = path.split(".");
  return (item) => {
    let value = Object.hasOwn(item.data, parts[0]) ? item.data : item;
    for (const part of parts) value = own(value, part);
    return value;
  };
}

function timestamp(data) {
  const value = own(data, "publishedAt") ?? own(data, "timestamp") ?? own(data, "observedAt");
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  if (value != null) return typeof value === "string" ? Date.parse(value) : NaN;
  const date = own(data, "quoteDate");
  const time = own(data, "quoteTime");
  return typeof date === "string" && typeof time === "string" ? Date.parse(date + "T" + time) : NaN;
}

function violations(items, invalid) {
  let count = 0;
  for (const item of items) if (invalid(item)) count++;
  return count;
}

function rangeCheck(items, path, bounds) {
  const field = label(path);
  const read = fieldReader(path);
  const min = own(bounds, "min");
  const max = own(bounds, "max");
  const lower = min ?? -Infinity;
  const upper = max ?? Infinity;
  if (
    (min === undefined && max === undefined) ||
    (min !== undefined && !Number.isFinite(min)) ||
    (max !== undefined && !Number.isFinite(max)) ||
    lower > upper
  ) {
    return { code: "range", field, status: "hold", message: "Check the numeric limits for " + field + "." };
  }
  const affected = violations(items, (item) => {
    const number = read(item);
    return !Number.isFinite(number) || number < lower || number > upper;
  });
  const limit =
    min === undefined
      ? "at most " + max
      : max === undefined
        ? "at least " + min
        : "between " + min + " and " + max + " inclusive";
  return {
    code: "range",
    field,
    status: affected ? "hold" : "pass",
    affected,
    message: affected
      ? "Missing, nonnumeric or out-of-range " + field + ". Expected a number " + limit + "."
      : "All values for " + field + " are " + limit + ".",
  };
}

function dropCheck(received, baseline, threshold) {
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100) {
    return {
      code: "drop",
      status: "hold",
      message: "Set the row drop threshold to a whole percentage from 1 to 100.",
    };
  }
  if (!baseline) {
    return { code: "drop", status: "pending", message: "Waiting for a positive accepted row count." };
  }
  // Cross multiplication avoids rounding an observed loss to the threshold.
  const hold = (BigInt(baseline) - BigInt(received)) * 100n >= BigInt(baseline) * BigInt(threshold);
  return {
    code: "drop",
    status: hold ? "hold" : "pass",
    message: hold
      ? "Row count fell by at least " + threshold + "% from the last accepted run."
      : "Row count stayed above the " + threshold + "% loss threshold.",
  };
}

export function assessQuality(items, contract, baselineCount, nowMs = Date.now()) {
  const baseline = Number.isSafeInteger(baselineCount) && baselineCount >= 0 ? baselineCount : null;
  const minimum = contract?.minItems ?? 1;
  const checks = [
    {
      code: "volume",
      status: items.length < minimum ? "hold" : "pass",
      message:
        items.length < minimum
          ? "Expected at least " + minimum + " records, received " + items.length + "."
          : "Minimum record count met (" + minimum + ").",
    },
  ];

  if (contract) {
    const identifiers = new Set(items.map((item) => item.id));
    const repeated = items.length - identifiers.size;
    checks.push({
      code: "duplicate",
      status: repeated ? "hold" : "pass",
      affected: repeated,
      message: repeated
        ? "Duplicate item identifiers. Check the configured identity fields."
        : "Item identifiers are unique.",
    });
    if (contract.currency) {
      const currency = contract.currency.toUpperCase();
      const affected = violations(items, (item) => {
        const value = own(item.data, "currency");
        return typeof value !== "string" || value.toUpperCase() !== currency;
      });
      checks.push({
        code: "currency",
        status: affected ? "hold" : "pass",
        affected,
        message: affected
          ? "Currency is missing or differs from the required " + currency + "."
          : "All currencies match " + currency + ".",
      });
    }
    for (const path of contract.requiredFields ?? []) {
      const field = label(path);
      const read = fieldReader(path);
      const affected = violations(items, (item) => {
        const value = read(item);
        return value == null || (typeof value === "string" && !value.trim());
      });
      checks.push({
        code: "required",
        field,
        status: affected ? "hold" : "pass",
        affected,
        message: affected ? "Missing required field: " + field : "Every record has " + field + ".",
      });
    }
    if (contract.maxAgeMinutes !== undefined) {
      // As in the runner, any unparseable timestamp invalidates the batch.
      // For fully dated batches, compare the newest reading to the limit.
      const latest = items.reduce((max, item) => Math.max(max, timestamp(item.data)), -Infinity);
      const cutoff = nowMs - contract.maxAgeMinutes * 60000;
      const fresh = Number.isFinite(latest) && latest >= cutoff;
      checks.push({
        code: "freshness",
        status: fresh ? "pass" : "hold",
        message: fresh
          ? "Latest reading meets the freshness limit."
          : "Source readings exceeded the freshness limit or have no valid timestamp.",
      });
    }
    if (contract.maxDropPercent !== undefined) {
      checks.push(dropCheck(items.length, baseline, contract.maxDropPercent));
    }
    for (const [path, bounds] of Object.entries(contract.numericRanges ?? {})) {
      checks.push(rangeCheck(items, path, bounds));
    }
  }
  return {
    status: checks.some((check) => check.status === "hold") ? "hold" : "pass",
    baselineCount: baseline,
    checks,
  };
}
