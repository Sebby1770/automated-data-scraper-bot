import { describe, expect, it, vi } from "vitest";
import { createConfig, defaultDraft, sources, toYaml } from "../docs/watch-model.js";
import { importConfig } from "../src/config-import.js";

describe("public demo to dashboard handoff", () => {
  it.each(Object.keys(sources))("accepts exported %s YAML without fetching or sending", async (id) => {
    const yaml = toYaml(createConfig(id, defaultDraft(id)));
    const user = { workspace: "default", role: "operator", name: "Buyer", profiles: ["config.example.yml"] };
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
    try {
      const preview = await importConfig(user, { yaml });
      expect(preview.canRun).toBe(true);
      expect(preview.config.sources.map(source => source.id)).toEqual([sources[id].config.id]);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
});
