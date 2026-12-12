import { moneyInPence, readCatalogue, replay } from "./replay.js";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";

const { values } = parseArgs({
  options: {
    input: { type: "string" },
    ceiling: { type: "string", default: "25" },
    baseline: { type: "string", default: "35" },
    benchmark: { type: "boolean" },
    summary: { type: "boolean" },
  },
});
const input = readCatalogue(values.input);
const run = () => replay(input, moneyInPence(values.ceiling), moneyInPence(values.baseline));
if (values.benchmark) {
  run();
  const reports = [1, 5, 10].map((multiplier) => {
    const samples = [];
    for (let i = 0; i < 40; i++) {
      const start = performance.now();
      for (let j = 0; j < multiplier; j++) run();
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    return {
      multiplier,
      observationsPerBatch: input.records.length * multiplier,
      p95BatchMs: samples[37],
      observationsPerSecond: (40000 * multiplier * input.records.length) / samples.reduce((a, b) => a + b, 0),
    };
  });
  console.log(JSON.stringify({ scope: "In-memory paired rule evaluation only", reports }, null, 2));
} else {
  const result = run();
  console.log(JSON.stringify({ ...result, rows: values.summary ? undefined : result.rows }, null, 2));
}
