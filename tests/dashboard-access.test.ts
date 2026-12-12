import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { authenticate, requireLiveStorage } from "../src/access.js";
import { createApi } from "../src/http-api.js";
import { loadConfig } from "../src/config.js";
import { importConfig } from "../src/config-import.js";
import { fetchWithTimeout, publicAddress } from "../src/utils/http.js";

const viewer = { token: "viewer-id", name: "Buyer", workspace: "books", role: "viewer", profiles: ["configs/retail-watch.yml"] };
const operator = { ...viewer, token: "operator-id", name: "Operator", role: "operator" };
const admin = { ...operator, token: "admin-id", name: "Admin", role: "admin" };
const secondTeam = { ...admin, token: "other-id", workspace: "other" };

function hosted() {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("DASHBOARD_SECRET", "");
  vi.stubEnv("REVIEW_FILE", ":memory:");
  vi.stubEnv("DASHBOARD_USERS", JSON.stringify([viewer, operator, admin, secondTeam]));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("hosted dashboard boundaries", () => {
  it("requires credentials and rejects duplicate identities without logging their values", () => {
    hosted();
    vi.stubEnv("DASHBOARD_USERS", "");
    expect(createApi).toThrow(/Configure DASHBOARD_SECRET/);
    vi.stubEnv("DASHBOARD_USERS", JSON.stringify([viewer, viewer]));
    expect(createApi).toThrow("Invalid DASHBOARD_USERS configuration or duplicate token.");
    vi.stubEnv("DASHBOARD_USERS", "");
    vi.stubEnv("DASHBOARD_SECRET", "private");
    expect(authenticate("Bearer private")?.role).toBe("admin");
    expect(authenticate("wrong")).toBeUndefined();
  });

  it("scopes reads, actions and paused jobs by authenticated workspace and approved profile", async () => {
    hosted();
    const server = createApi().listen(0, "127.0.0.1");
    await once(server, "listening");
    const root = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const request = (route: string, token?: string, body?: unknown) => fetch(root + "/api/" + route, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    try {
      expect((await request("health")).status).toBe(200);
      for (const path of ["config", "config/profiles", "config/validate", "session", "metrics", "review"]) {
        expect((await request(path)).status).toBe(401);
      }
      const session = await (await request("session", viewer.token)).json();
      expect(session.data).toEqual({ name: "Buyer", role: "viewer", workspace: "books" });
      const list = await (await request("config/profiles", viewer.token)).json();
      expect(list.data.profiles.map((p: { id: string }) => p.id)).toEqual(viewer.profiles);
      for (const path of ["config?configPath=../.env", "config/validate?configPath=config.example.yml", "review?profile=config.example.yml"]) {
        expect((await request(path, viewer.token)).status).toBe(403);
      }
      expect((await request("run", operator.token, { configPath: "../../.env" })).status).toBe(403);
      expect((await request("run", viewer.token, {})).status).toBe(403);
      expect((await request("review/pause", operator.token, { paused: true })).status).toBe(403);
      expect((await request("review/pause", admin.token, { paused: true })).status).toBe(200);
      expect((await request("run", operator.token, { dryRun: false })).status).toBe(409);
      expect((await (await request("review", admin.token)).json()).data.paused).toBe(true);
      expect((await (await request("review", secondTeam.token)).json()).data.paused).toBe(false);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });

  it("requires persistent files for serverless live jobs", () => {
    hosted();
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("STATE_DRIVER", "file");
    vi.stubEnv("OPERATIONS_FILE", "/storage/ledger.sqlite");
    vi.stubEnv("PRICE_HISTORY_FILE", "/storage/history.json");
    vi.stubEnv("STATE_FILE", "/storage/../tmp/seen.json");
    expect(requireLiveStorage).toThrow(/persistent/);
    vi.stubEnv("STATE_FILE", "/storage/seen.json");
    expect(requireLiveStorage).not.toThrow();
    vi.stubEnv("STATE_DRIVER", "memory");
    expect(requireLiveStorage).toThrow(/persistent/);
  });

  it("never substitutes a sample for an explicit missing configuration", () => {
    expect(() => loadConfig("configs/missing-profile.yml")).toThrow();
  });
});

describe("YAML handoff", () => {
  it("previews only approved targets and blocks provider sends during simulation", async () => {
    hosted();
    const user = authenticate(operator.token)!;
    const config = loadConfig("configs/retail-watch.yml");
    const fetchMock = vi.fn(async () => new Response('<article class="product_pod"><h3><a href="/book" title="Test"></a></h3><p class="price_color">£24.50</p></article>'));
    vi.stubGlobal("fetch", fetchMock);
    const preview = await importConfig(user, { yaml: stringify(config) });
    expect(preview.canRun).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    const result = await importConfig(user, { yaml: stringify(config), dryRun: true });
    expect(result).toMatchObject({ summary: { itemCount: 1, matchedCount: 1, notificationsSuppressed: true } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const changed = stringify(config).replace("books.toscrape.com", "private.example.com");
    await expect(importConfig(user, { yaml: changed, dryRun: true })).rejects.toMatchObject({ status: 403 });
    await expect(importConfig(user, { yaml: "unsupported: true\n" + stringify(config) })).rejects.toMatchObject({ status: 400 });
    await expect(importConfig(user, { yaml: stringify(config).replace("DISCORD_WEBHOOK_URL", "DASHBOARD_SECRET") })).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("HTTP fetch controls", () => {
  it("filters non-public DNS results and denies unapproved redirects before a second request", async () => {
    for (const address of ["0.0.0.0", "127.0.0.1", "169.254.169.254", "192.168.2.1", "172.31.0.1", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1"]) {
      expect(publicAddress(address)).toBe(false);
    }
    expect(publicAddress("1.1.1.1")).toBe(true);
    expect(publicAddress("2606:4700:4700::1111")).toBe(true);
    const mock = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://other.example.org/" } }));
    vi.stubGlobal("fetch", mock);
    await expect(fetchWithTimeout("https://example.org/", { timeoutMs: 1000 })).rejects.toThrow(/redirect denied/);
    await expect(fetchWithTimeout("http://127.1", { timeoutMs: 1000 })).rejects.toThrow(/public HTTPS/);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("rejects oversize bodies even with no content-length header", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array(5 * 1024 * 1024 + 1)));
    await expect(fetchWithTimeout("https://example.org/", { timeoutMs: 1000 })).rejects.toThrow(/5 MiB/);
  });
});
