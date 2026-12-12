import { load } from "cheerio";
import { z } from "zod";
import { AccessError } from "./access.js";
import { toNumber } from "./utils/object.js";

export const repairRequest = z.object({
  source: z.string().max(120),
  current: z.string().max(250),
  samples: z
    .array(z.object({ html: z.string().min(1).max(20000), expected: z.number().nonnegative().finite() }))
    .min(2)
    .max(10),
  useModel: z.boolean().optional(),
});

// The optional local model can only rank candidates that already passed every sample.
export async function suggestRepair(input: z.infer<typeof repairRequest>) {
  if (new Set(input.samples.map((s) => s.expected)).size < 2)
    throw new AccessError(400, "Provide two different expected prices.");
  const docs = input.samples.map((sample) => load(sample.html));
  const candidates = new Set<string>();
  docs[0]("[class]").each((_, el) => {
    for (const token of (docs[0](el).attr("class") ?? "").split(/\s+/)) {
      if (candidates.size < 64 && /^[a-zA-Z][\w-]{0,63}$/.test(token)) candidates.add("." + token);
    }
  });
  const valid = [...candidates]
    .filter(
      (selector) =>
        selector !== input.current &&
        docs.every(
          ($, i) => $(selector).length === 1 && toNumber($(selector).text()) === input.samples[i].expected,
        ),
    )
    .sort((a, b) => Number(/price|amount|cost/i.test(b)) - Number(/price|amount|cost/i.test(a)));
  if (!valid.length)
    throw new AccessError(422, "No single class matched every expected price. Check the examples.");
  if (!input.useModel) return { selector: valid[0], checked: docs.length, method: "Fixture validation" };
  const model = process.env.REPAIR_OLLAMA_MODEL;
  if (!model) throw new AccessError(409, "Set REPAIR_OLLAMA_MODEL on the server to enable local ranking.");
  const response = await fetch("http://127.0.0.1:11434/api/generate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(15000),
    redirect: "error",
    body: JSON.stringify({
      model,
      stream: false,
      format: "json",
      prompt:
        "Choose the most stable price class from this list. Return JSON with key selector. " +
        JSON.stringify(valid),
    }),
  });
  if (!response.ok) throw new AccessError(502, "Local ranking is unavailable.");
  const choice = JSON.parse(((await response.json()) as { response: string }).response).selector;
  if (!valid.includes(choice)) throw new AccessError(422, "Suggested class failed fixture validation.");
  return { selector: choice, checked: docs.length, method: "Local model + fixture validation" };
}
