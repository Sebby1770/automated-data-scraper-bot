import express, { type Express } from "express";
import { z } from "zod";
import { AccessError, profileFor, type DashboardUser } from "./access.js";
import { catalogueRule, compareCatalogue, importedPrice } from "./policy-preview.js";
import { loadConfig } from "./config.js";
import { retryDeliveries } from "./runner.js";
import { getOperations, reconcileDelivery } from "./state/operations.js";
import { disposition, reviewStore, threshold } from "./review-store.js";
import { repairRequest, suggestRepair } from "./repair.js";
import { stableHash } from "./utils/hash.js";
import type { BotConfig, RunSummary } from "./types.js";

export function activeProfile(workspace: string, profile: string, config: BotConfig) {
  if (process.env.VERCEL) return config;
  const revision = reviewStore().settings(workspace, profile).active;
  const active = reviewStore().activeConfig(workspace, profile, config, revision);
  return { ...active, policyRevision: revision, policyHash: stableHash(active) };
}
export function assertRunning(workspace: string, profile: string) {
  if (!process.env.VERCEL && reviewStore().settings(workspace, profile).paused)
    throw new AccessError(409, "Live delivery paused. An administrator can resume it in Operations.");
}
export function recordResult(
  user: Pick<DashboardUser, "name" | "workspace">,
  summary: RunSummary,
  profile: string,
) {
  if (!process.env.VERCEL) reviewStore().record(user, profile, summary);
}

function describe(config: BotConfig) {
  const thresholds = config.rules.flatMap((rule, i) =>
    (["all", "any"] as const).flatMap((clause) =>
      (rule[clause] ?? []).flatMap((c, index) =>
        typeof c.value === "number" && ["<", "<=", ">", ">=", "==", "!="].includes(c.operator)
          ? [
              {
                rule: i,
                clause,
                index,
                label: rule.name + " · " + c.field + " " + c.operator,
                value: c.value,
              },
            ]
          : [],
      ),
    ),
  );
  const mappings = config.sources.flatMap((s) =>
    s.type === "html" &&
    s.fields.price &&
    !s.fields.price.attr &&
    ["price", "number"].includes(s.fields.price.transform ?? "")
      ? [{ source: s.id, current: s.fields.price.selector }]
      : [],
  );
  return { thresholds, mappings, fingerprint: stableHash(config) };
}

export function mountReview(app: Express) {
  const router = express.Router();
  router.use((req, res, next) => {
    const user = res.locals.user as DashboardUser;
    if (!user) throw new AccessError(401, "Authentication required.");
    if (process.env.VERCEL)
      throw new AccessError(409, "Use the persistent Node installation for the shared review queue.");
    const readOnly = req.method === "GET" || req.method === "HEAD";
    if (!readOnly && user.role === "viewer") throw new AccessError(403, "Operator access required.");
    if (
      !readOnly &&
      !["/case", "/retry", "/demo", "/outcomes/import"].includes(req.path) &&
      user.role !== "admin"
    )
      throw new AccessError(403, "Administrator access required.");
    const demo = req.query.mode === "demo";
    if (demo && !["/", "/case", "/demo", "/outcomes", "/outcomes/import"].includes(req.path))
      throw new AccessError(400, "Choose a live profile.");
    res.locals.profile = profileFor(user, req.query.profile);
    res.locals.caseProfile = res.locals.profile + (demo ? "::demo" : "");
    res.set("Cache-Control", "no-store");
    next();
  });
  router.get("/outcomes", (req, res) => {
    const { user, caseProfile } = res.locals;
    const data = reviewStore().outcomes(user.workspace, caseProfile);
    if (req.query.export === "1") {
      reviewStore().log(user, caseProfile, "orders-export", data.lines.length + " order lines");
      res.attachment("purchase-outcomes.json");
    }
    res.json({ ok: true, data });
  });
  router.post("/outcomes/import", (req, res) => {
    const { user, caseProfile } = res.locals;
    res.json({ ok: true, data: reviewStore().importOutcomes(user, caseProfile, req.body) });
  });
  router.get("/", (req, res) => {
    const { user, profile } = res.locals;
    const state = reviewStore().list(user.workspace, res.locals.caseProfile);
    const ops = getOperations(user.workspace, 200, res.locals.caseProfile);
    const config = loadConfig(profile);
    const runs = ops.runs.map((r) => ({
      id: r.runId,
      started: r.startedAt,
      finished: r.finishedAt,
      alerts: r.alertCount,
      errors: r.errors.length,
      items: r.itemCount,
      health: r.sourceHealth?.map((s) => ({ ...s, error: s.error ? "Source needs attention" : undefined })),
    }));
    const data = {
      ...state,
      profile,
      ...describe(config),
      interval: config.settings.runIntervalSeconds,
      targets: config.notifiers.filter((n) => n.enabled !== false).map((n) => n.type),
      sources: config.sources.map((s) => s.label ?? s.id),
      skips: ops.skips,
      attempts: ops.attempts.map((d) => ({ ...d, error: d.error ? "Provider request failed" : undefined })),
      deliveries: ops.deliveries.map((d) => ({
        ...d,
        error: d.error ? "Provider request failed" : undefined,
      })),
      runs,
    };
    if (req.query.export === "1") {
      reviewStore().log(user, res.locals.caseProfile, "export", state.cases.length + " cases");
      res.attachment("review-history.json");
    }
    res.json({ ok: true, data });
  });
  router.post("/demo", (_req, res) => {
    const { user, profile } = res.locals;
    reviewStore().seed(user.workspace, profile + "::demo");
    res.json({ ok: true });
  });
  router.post("/case", (req, res) => {
    const { user } = res.locals;
    reviewStore().review(user, res.locals.caseProfile, disposition.parse(req.body));
    res.json({ ok: true });
  });
  router.post("/revisions", (req, res) => {
    const { user, profile } = res.locals;
    const { fingerprint, ...patch } = z.looseObject({ fingerprint: z.string() }).parse(req.body);
    const config = loadConfig(profile);
    if (fingerprint !== stableHash(config))
      throw new AccessError(409, "Profile changed. Refresh and review your edit.");
    const parsed =
      patch.yaml !== undefined
        ? { ...importedPrice(config, z.string().min(1).max(65536).parse(patch.yaml)), reason: patch.reason }
        : patch;
    const change = threshold.parse(parsed);
    const base = catalogueRule(config, change.rule);
    const comparison = base ? compareCatalogue(base.limit, change.value) : undefined;
    const id = reviewStore().draft(user, profile, config, change, comparison);
    res.json({ ok: true, data: { id } });
  });
  router.post("/repair", async (req, res) => {
    const { user, profile } = res.locals;
    const input = repairRequest.parse(req.body);
    const config = loadConfig(profile);
    const source = describe(config).mappings.find((m) => m.source === input.source);
    if (!source || input.current !== source.current)
      throw new AccessError(409, "Check the current approved mapping.");
    const proposal = await suggestRepair(input);
    const id = reviewStore().draft(user, profile, config, {
      source: source.source,
      selector: proposal.selector,
      reason: proposal.method + " · " + proposal.checked + " price examples verified",
    });
    res.json({ ok: true, data: { id, ...proposal } });
  });
  router.post("/activate", (req, res) => {
    const { user, profile } = res.locals;
    const v = z.number().int().nonnegative();
    const edit = z.object({ id: v, expected: v, reason: z.string().trim().min(1).max(300) }).parse(req.body);
    reviewStore().activate(user, profile, loadConfig(profile), edit.id, edit.expected, edit.reason);
    res.json({ ok: true });
  });
  router.post("/pause", (req, res) => {
    const { user, profile } = res.locals;
    reviewStore().pause(user, profile, z.boolean().parse(req.body.paused));
    res.json({ ok: true });
  });
  router.post("/reconcile", (req, res) => {
    const { user, profile } = res.locals;
    const { messageId, destination, outcome } = z
      .object({
        messageId: z.string().min(1).max(200),
        destination: z.string().min(1).max(300),
        outcome: z.enum(["accepted", "failed"]),
      })
      .parse(req.body);
    try {
      reconcileDelivery(user.workspace, profile, messageId, destination, outcome);
    } catch {
      throw new AccessError(
        409,
        "Receipt no longer available for reconciliation. Refresh the delivery history.",
      );
    }
    reviewStore().log(user, profile, "reconcile", messageId + " · " + destination + " · " + outcome);
    res.json({ ok: true });
  });
  router.post("/retry", async (_req, res) => {
    const { user, profile } = res.locals;
    assertRunning(user.workspace, profile);
    const receipts = await retryDeliveries(activeProfile(user.workspace, profile, loadConfig(profile)), {
      workspace: user.workspace,
      profile,
    });
    reviewStore().log(user, profile, "retry", receipts.length + " receipts");
    res.json({ ok: true, data: { count: receipts.length } });
  });
  router.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof z.ZodError) {
      res.status(400).json({ ok: false, error: error.issues[0].message });
      return;
    }
    next(error);
  });
  app.use("/api/review", router);
}
