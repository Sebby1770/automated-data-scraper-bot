// A passed baseline has unique, nonblank identifiers. Never pick one of
// several current matches to claim that a specific value changed.
export const categories = {
  issue: "Flagged",
  absent: "Missing",
  added: "New",
  changed: "Changed",
  other: "Other",
};
export function evidence(current, baseline, mapping, contract) {
  const { metric } = mapping;
  const bounds = contract.numericRanges?.[metric];
  const prior = new Map(baseline?.items.map(({ id, data }) => [id, data[metric]]));
  const frequency = new Map();
  for (const { id } of current.items) frequency.set(id, (frequency.get(id) ?? 0) + 1);

  const groups = Object.fromEntries(Object.keys(categories).map((key) => [key, []]));
  current.items.forEach(({ id, data }, i) => {
    const issues = [];
    if (!id) issues.push("Missing ID");
    const repeated = frequency.get(id) > 1;
    if (repeated) issues.push("Duplicate ID");
    const value = data[metric];
    if (bounds) {
      if (!Number.isFinite(value)) issues.push("Missing or invalid number");
      else if (value < bounds.min) issues.push("Below " + bounds.min);
      else if (value > bounds.max) issues.push("Above " + bounds.max);
    }
    let kind = "other",
      note = baseline ? "Unchanged" : "No baseline";
    if (issues.length) {
      kind = "issue";
      note = issues.join(" · ");
    } else if (baseline && !prior.has(id)) {
      kind = "added";
      note = "New ID";
    } else if (baseline && metric && prior.get(id) !== value) {
      kind = "changed";
      note = "Value changed";
    }
    groups[kind].push({
      id,
      row: i + 1,
      before: repeated ? undefined : prior.get(id),
      value,
      kind,
      note,
      repeated,
    });
  });
  for (const [id, before] of prior) {
    if (!frequency.has(id)) groups.absent.push({ id, before, kind: "absent", note: "Missing from run" });
  }
  return groups;
}

// Compare two full replays using identical settings. A new accepted run
// can move the baseline even if the following decision stays the same.
export function compareReplays(current, proposed) {
  const kept = (list) =>
    list.reduce((n, entry) => n + (entry.quality.status === "pass" ? entry.count : 0), 0);
  const changes = current.map((run, i) => {
    const next = proposed[i];
    return {
      run: run.run,
      before: run.quality.status,
      after: next.quality.status,
      baselineChanged:
        run.baselineRun !== next.baselineRun || run.quality.baselineCount !== next.quality.baselineCount,
    };
  });
  return {
    acceptedBefore: kept(current),
    acceptedAfter: kept(proposed),
    released: changes.filter((c) => c.before !== c.after && c.after === "pass").map((c) => c.run),
    held: changes.filter((c) => c.before !== c.after && c.after === "hold").map((c) => c.run),
    baselines: changes.filter((c) => c.baselineChanged).map((c) => c.run),
    changes,
  };
}
