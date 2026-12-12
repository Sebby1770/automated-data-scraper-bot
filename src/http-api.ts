import express, { type ErrorRequestHandler, type Response } from "express";
import { z } from "zod";
import { AccessError, authenticate, hosted, profileFor, type DashboardUser } from "./access.js";
import {
  digestPreviewResponse, getHealthResponse, getMetricsResponse, parseNlRuleResponse,
  readDashboardSecret, sandboxTestResponse, testNotifierResponse, runScrapeResponse,
  getConfigProfilesResponse, getConfigResponse, getConfigValidationResponse
} from "./api.js";
import { loadConfig } from "./config.js";
import { importConfig } from "./config-import.js";
import { activeProfile, mountReview } from "./review-routes.js";

function userOf(response: Response): DashboardUser {
  return response.locals.user;
}

const handleError: ErrorRequestHandler = (err, _request, response, next) => {
  if (response.headersSent) return next(err);
  if (err instanceof AccessError) {
    response.status(err.status).json({ ok: false, error: err.message });
    return;
  }
  const badInput = err instanceof z.ZodError || err.type === "entity.parse.failed";
  const tooLarge = err.type === "entity.too.large";
  response.status(badInput ? 400 : tooLarge ? 413 : 500).json({
    ok: false,
    error: badInput ? "Check the request fields." : tooLarge ? "Request exceeds 256 KiB." : "Dashboard request failed."
  });
};

export function createApi() {
  // Fail before binding a port if hosted credentials are missing or malformed.
  authenticate();
  const app = express();
  app.disable("x-powered-by");
  app.get("/api/health", (_request, response) => {
    response.json(getHealthResponse());
  });
  app.use("/api", (request, response, next) => {
    response.set("Cache-Control", "no-store");
    const user = authenticate(readDashboardSecret(request.headers));
    if (!user) throw new AccessError(401, "Unauthorized");
    if (!hosted() && !["127.0.0.1", "localhost", "[::1]"].includes(request.hostname)) {
      throw new AccessError(403, "Use the local dashboard address.");
    }
    // A browser must not submit a simple cross-site form to a local dashboard.
    if (!["GET", "HEAD"].includes(request.method) && !request.is("application/json")) {
      throw new AccessError(415, "Send JSON to the dashboard.");
    }
    response.locals.user = user;
    next();
  });
  app.use("/api", express.json({ limit: "256kb" }));
  app.get("/api/session", (_request, response) => {
    const { workspace, role, name } = userOf(response);
    response.json({ ok: true, data: { workspace, role, name } });
  });

  mountReview(app);

  app.get("/api/config/profiles", (_request, response) => {
    response.json(getConfigProfilesResponse(userOf(response)));
  });
  app.get("/api/config", (request, response) => {
    const profile = z.string().optional().parse(request.query.configPath);
    response.json(getConfigResponse(profile, userOf(response)));
  });
  app.get("/api/config/validate", (request, response) => {
    const profile = z.string().optional().parse(request.query.configPath);
    response.json(getConfigValidationResponse(profile, userOf(response)));
  });
  app.post("/api/config/import", async (request, response) => {
    response.json({ ok: true, data: await importConfig(userOf(response), request.body) });
  });
  app.get("/api/metrics", (_request, response) => {
    const user = userOf(response);
    if (user.role !== "admin" || user.profiles) throw new AccessError(403, "Global administrator required.");
    response.type("text/plain; version=0.0.4; charset=utf-8").send(getMetricsResponse());
  });
  app.post("/api/run", async (request, response) => {
    const user = userOf(response);
    if (user.role === "viewer") throw new AccessError(403, "Operator access required.");
    const body = z.object({
      configPath: z.string().optional(),
      dryRun: z.boolean().default(true),
      requestId: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/).optional()
    }).strict().parse(request.body);
    const result = await runScrapeResponse(body, readDashboardSecret(request.headers));
    response.status(result.ok ? 200 : 401).json(result);
  });
  app.post("/api/test-notifier", async (request, response) => {
    const user = userOf(response);
    if (user.role !== "admin" || user.profiles) throw new AccessError(403, "Global administrator required.");
    const result = await testNotifierResponse(request.body ?? {}, readDashboardSecret(request.headers));
    response.status(result.ok ? 200 : 400).json(result.ok ? result : { ok: false, error: "Check the notifier credentials and destination." });
  });
  app.post("/api/nl-rules/parse", (request, response) => {
    response.json(parseNlRuleResponse(request.body ?? {}));
  });
  app.post("/api/sandbox/test", (request, response) => {
    const user = userOf(response);
    const profile = profileFor(user, request.body?.configPath);
    const config = activeProfile(user.workspace, profile, loadConfig(profile));
    const result = sandboxTestResponse(request.body ?? {}, config);
    response.json(result.ok ? result : { ok: false, error: "Check your sample and rule name." });
  });
  app.post("/api/digest/preview", (request, response) => {
    response.json(digestPreviewResponse(request.body ?? {}));
  });
  app.use("/api", (_request, response) => {
    response.status(404).json({ ok: false, error: "Unknown dashboard endpoint." });
  });
  app.use(handleError);
  return app;
}
