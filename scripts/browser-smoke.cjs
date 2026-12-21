/* eslint-disable @typescript-eslint/no-require-imports */
/* global require, __dirname, Buffer, console, process, URL, setTimeout, clearTimeout, window, document, requestAnimationFrame, localStorage, sessionStorage */
// Build first. Playwright finds installed Google Chrome on Windows, macOS and Linux.
// Set CHROME_PATH to use a specific Chrome or Chromium executable.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const { createServer } = require("node:net");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");

const root = join(__dirname, "..");
const token = randomBytes(32).toString("hex");

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  listener.close();
  await once(listener, "close");
  return port;
}

function fixtures(dir) {
  for (const file of ["config.example.yml", "dist/client", "docs/assets/pricing-replay.csv"]) {
    fs.cpSync(join(root, file), join(dir, file), { recursive: true });
  }
  fs.mkdirSync(join(dir, "configs"));
  const example = fs.readFileSync(join(dir, "config.example.yml"), "utf8");
  fs.writeFileSync(join(dir, "configs", "second.yml"), example.replace("TSLA quote", "QA Test Quote"));
}

async function audit(page, screen) {
  const problems = [];
  for (const width of [1440, 390, 320, 768, 1024]) {
    await page.setViewportSize({ width, height: 960 });
    const overflow = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return document.documentElement.scrollWidth - window.innerWidth;
    });
    if (overflow > 1) problems.push({ width, overflow });
    if (width !== 1440 && width !== 390) continue;
    if (!await page.evaluate(() => !!window.axe)) {
      await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    }
    const findings = await page.evaluate(async () => {
      const result = await window.axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }
      });
      return result.violations.map(v => ({ rule: v.id, selectors: v.nodes.slice(0, 5).map(n => n.target) }));
    });
    if (findings.length) problems.push({ width, findings });
  }
  assert.equal(problems.length, 0, screen + " failed layout or accessibility checks " + JSON.stringify(problems));
  await page.setViewportSize({ width: 1440, height: 960 });
  console.log("Passed layout and axe checks for " + screen);
}

// Only the response at the browser boundary is simulated. The actual server
// never contacts a source or submits a notification during this exercise.
async function qualityHistory() {
  const { assessQuality } = await import("../docs/quality.js");
  const priceRule = { maxDropPercent: 25, numericRanges: { price: { min: 0, max: 50 } } };
  const count = 13;
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => {
    const started = new Date(now - i * 300000).toISOString();
    const products = ([1, 5, 7, 9].includes(i) ? [-4] : [4, 12, 18, 22]).map((price, j) => ({ id: String(j), data: { price } }));
    const quality = assessQuality(products, priceRule, i === count - 1 ? undefined : 4);
    const held = quality.status === "hold";
    const health = [{
      sourceId: "retail-demo-books", sourceLabel: "Retail demo watch", itemCount: products.length,
      status: held ? "degraded" : "healthy", lastFetchAt: started, quality,
      lastGoodAt: held ? new Date(now - (i + 1) * 300000).toISOString() : started
    }];
    if (i <= 2) health.push({
      sourceId: "tsla-stock", sourceLabel: "TSLA quote", itemCount: 0,
      lastFetchAt: started, ...(i === 1 ? {} : { status: "failed", error: "Source needs attention" })
    });
    if (i === 2) health.push({
      sourceId: "older", sourceLabel: "Earlier source", itemCount: 3,
      status: "healthy", lastFetchAt: started, lastGoodAt: started
    });
    return { id: "quality-" + i, started, finished: started, items: held ? 0 : products.length,
      alerts: 0, errors: health.filter(s => s.status === "failed" || s.status === "degraded").length, health };
  });
}

async function exercise(page, origin) {
  const errors = [];
  const allowedPosts = new Set(["demo", "case", "pause", "revisions", "activate", "repair", "outcomes/import"]
    .map(action => "/api/review/" + action));
  page.on("pageerror", error => errors.push(error.name));
  page.on("response", response => {
    const { pathname } = new URL(response.url());
    if (response.status() === 401 && pathname === "/api/session") return;
    if (response.status() >= 400) errors.push([pathname, response.status()]);
  });
  // No external requests, scrape runs, model calls, retries or notifier tests.
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && (request.method() === "GET" ||
        (request.method() === "POST" && allowedPosts.has(url.pathname)))) return route.continue();
    errors.push("Blocked unexpected request");
    return route.abort();
  });
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const wait = text => page.getByText(text, { exact: true }).first().waitFor();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  async function login() {
    await fill("Dashboard token", token);
    await click("Sign in");
    await wait("Review inbox");
  }

  await page.goto(origin);
  await wait("Sign in");
  await audit(page, "sign-in");
  await login();
  await click("Load 15 sample cases");
  await wait("15 of 15 cases");
  await page.locator(".caseList button").nth(1).click();
  const note = "Verified against the second offer";
  await fill("Owner", "Test buyer");
  await fill("Review note", note);
  await click("Assign");
  await wait("Saved to workspace.");
  await page.locator("#detail .eyebrow").filter({ hasText: /assigned/i }).waitFor();
  await page.locator("#detail summary").click();
  await audit(page, "sample inbox");
  assert.match(page.url(), /mode=demo#E/);
  await page.reload();
  await wait("Sign in");
  await login();
  await wait("15 of 15 cases");
  assert.equal(await page.getByLabel("Review note").inputValue(), note);
  const download = page.waitForEvent("download");
  await click("Export JSON");
  const exported = JSON.parse(fs.readFileSync(await (await download).path(), "utf8"));
  assert.equal(exported.cases.length, 15);
  assert.ok(exported.cases.some(c => c.review.note === note && c.review.status === "assigned"));

  await click("Outcomes");
  await click("Preview 3 sample orders");
  await wait("Check the changes");
  await wait("3 new · 0 revised · 0 unchanged. Nothing has been saved.");
  await audit(page, "purchase preview");
  await click("Apply 3 changes");
  await wait("3 of 3 lines");
  await page.locator(".outcome-list button").filter({ hasText: "Field Notes" }).click();
  await page.locator(".outcome-metric.verified b").filter({ hasText: "£55.00" }).waitFor();
  await audit(page, "purchase ledger");
  await click("Correct invoice");
  await fill("Invoice total", "267.00");
  await click("Preview invoice");
  await click("Apply 1 change");
  await page.locator(".outcome-metric.verified b").filter({ hasText: "£53.00" }).waitFor();
  await page.locator(".outcome-detail summary").click();
  await wait("Revision 1 · Verified · £55.00");
  await page.locator(".outcome-weeks > summary").click();
  await page.locator(".outcome-week > summary").first().click();
  await wait("Correction · Field Notes");
  await wait("−£2.00");
  await audit(page, "weekly reconciliation");
  await page.locator(".outcome-movement button").first().click();
  const report = page.waitForEvent("download");
  await click("Export all CSV");
  const csv = fs.readFileSync(await (await report).path(), "utf8");
  assert.match(csv, /VerifiedSaving/);
  assert.match(csv, /"INV-01","267.00"/);
  await click("Open case E001");
  await page.locator("#detail h2").filter({ hasText: "Field Notes" }).waitFor();
  await click("Record purchase");
  await wait("New order line");
  assert.equal(await page.getByLabel("Product title").inputValue(), "Field Notes");
  await fill("Order ID", "QA-42");
  await click("Preview order");
  await click("Apply 1 change");
  await wait("4 of 4 lines");
  await click("Cancel line");
  await click("Preview cancellation");
  await click("Apply 1 change");
  await page.locator(".outcome-detail .cancelled").waitFor();
  await click("Import CSV");
  const template = page.waitForEvent("download");
  await click("Download CSV template");
  const header = fs.readFileSync(await (await template).path(), "utf8");
  const upload = () => page.getByLabel("Purchase CSV").setInputFiles({
    name: "test-orders.csv", mimeType: "text/csv",
    buffer: Buffer.from(header + "Supplier,PO-CA,2,1,,=SUM(1),X8,5,AUD,10,1,0,8,1,0,,,No,X8,AUD,Yes,Yes")
  });
  await upload();
  await click("Apply 1 change");
  await wait("5 of 5 lines");
  assert.equal(await page.locator(".outcome-total").count(), 2);
  await click("Import CSV");
  await upload();
  await wait("0 new · 0 revised · 1 unchanged. Nothing has been saved.");
  assert.equal(await page.getByRole("button", { name: /Apply .*change/ }).count(), 0);
  await click("Back to edit");
  await page.getByLabel("Purchase CSV").setInputFiles({
    name: "late-freight.csv", mimeType: "text/csv",
    buffer: Buffer.from(header + [
      "Supplier,PO-NEW,1,1,,Almanac,X9,5,GBP,10,1,0,8,1,,,,No,X9,GBP,Yes,Yes",
      "Supplier,PO-NEW,1,2,,Almanac,X9,5,GBP,10,1,0,8,1,,INV-22,43.00,No,X9,GBP,Yes,Yes"
    ].join("\r\n"))
  });
  await wait("1 new · 1 revised · 0 unchanged. Nothing has been saved.");
  const changes = page.locator(".outcome-change");
  assert.equal(await changes.count(), 2);
  assert.match(await changes.first().innerText(), /Revision 1/);
  assert.match(await changes.last().innerText(), /Revision 2/);
  await click("Apply 2 changes");
  await click("Complete costs");
  await fill("Offer freight", "3.00");
  await click("Preview missing costs");
  await click("Apply 1 change");
  await page.locator(".outcome-metric.verified b").filter({ hasText: "£7.00" }).waitFor();
  const safeDownload = page.waitForEvent("download");
  await click("Export all CSV");
  assert.ok(fs.readFileSync(await (await safeDownload).path(), "utf8").includes('"' + "'=SUM(1)" + '"'));
  await click("Return to live");
  await wait("No purchases recorded");
  assert.equal(await page.locator(".outcome-list").count(), 0);
  await click("Reviews");
  await wait("No live cases yet");
  await click("Operations");
  await click("Pause live delivery");
  await wait("Resume live delivery");
  await click("Resume live delivery");
  await wait("Pause live delivery");
  await audit(page, "operations");
  await page.locator(".quality-empty").waitFor();
  const runs = await qualityHistory();
  await page.route(origin + "/api/review?*", async route => {
    assert.equal(route.request().method(), "GET");
    const response = await route.fetch();
    const json = await response.json();
    json.data.runs = runs;
    await route.fulfill({ response, json });
  }, { times: 1 });
  await click("Refresh");
  await wait("No accepted run recorded");
  assert.match(await page.locator(".quality-detail").innerText(), /could not be read/);
  const incidents = page.getByRole("region", { name: "Incident history" });
  const rows = incidents.locator("li");
  assert.equal(await rows.count(), 4);
  assert.match(await rows.first().innerText(), /2 failed runs · 1 missing or unknown/);
  assert.match(await rows.first().innerText(), /10m/);
  assert.match(await rows.nth(1).innerText(), /1 held run · 1 row held/);
  await click("Next page");
  await wait("Showing 5–5 of 5");
  await click("Open 1");
  assert.equal(await rows.count(), 1);
  const reportDownload = page.waitForEvent("download");
  await click("Download all incidents");
  const incidentJson = fs.readFileSync(await (await reportDownload).path(), "utf8");
  assert.doesNotMatch(incidentJson, /TSLA|retail-demo|quality-|price|Source needs attention/i);
  const { runsReviewed, incidents: episodes } = JSON.parse(incidentJson);
  assert.equal(runsReviewed, 13);
  assert.equal(episodes.length, 5);
  assert.equal(episodes[0].missingOrUnknown, 1);
  assert.equal(episodes[1].heldRows, 1);
  const inspectRun = page.getByLabel("Inspect a source run");
  await incidents.getByRole("button", { name: /^First issue / }).press("Enter");
  await page.locator(".quality-detail h3:focus").waitFor();
  assert.equal(await inspectRun.inputValue(), "quality-2");
  await click("Back to incidents");
  await incidents.locator("button:focus").filter({ hasText: "First issue" }).waitFor();
  await incidents.getByRole("button", { name: /^Latest issue / }).click();
  assert.equal(await inspectRun.inputValue(), "quality-0");
  await click("Recovered 4");
  assert.equal(await rows.count(), 4);
  await rows.first().getByRole("button", { name: /^Inspect issue / }).click();
  await wait("Numeric range · price");
  assert.equal(await inspectRun.inputValue(), "quality-1");
  await rows.first().getByRole("button", { name: /^Recovery / }).click();
  await page.locator(".quality-reading").filter({ hasText: "Recovered" }).waitFor();
  assert.equal(await inspectRun.inputValue(), "quality-0");
  await click("All 5");
  const chooseSource = text => page.locator(".quality-sources button").filter({ hasText: text }).click();
  await chooseSource("Retail demo watch");
  await page.locator(".quality-reading").filter({ hasText: "Recovered" }).waitFor();
  await click("Previous issue");
  await wait("Numeric range · price");
  await wait("1 record affected");
  await wait("3 fewer");
  assert.equal(await page.locator(".quality-checks .hold").count(), 2);
  await wait("Last accepted count · 4");
  await audit(page, "source quality and incident history");
  await page.locator(".quality-chart button").last().press("Enter");
  await page.locator(".quality-reading").filter({ hasText: "Recovered" }).waitFor();
  await page.getByLabel("Inspect a source run").selectOption("quality-12");
  await wait("Pending");
  assert.equal(await page.locator(".quality-chart button").count(), 3);
  await click("Latest");
  await chooseSource("Earlier source");
  await wait("No individual checks were recorded for this run.");

  await click("Policies");
  await wait("Draft a threshold");
  await fill("Reason for change", "Compare the sample pricing rules");
  await page.getByLabel("Base condition").selectOption({ index: 1 });
  await fill("New value", "25");
  await click("Save draft");
  await wait("Publish #1");
  await page.getByText(/Sample replay · 40 → 15 reviews/).click();
  await click("Publish #1");
  await wait("Revision #1");
  await click("Revert to file");
  await wait("Approved file");
  for (const i of [1, 2]) {
    await fill("HTML sample " + i, '<span class="offer">£' + i + '3.50</span>');
    await fill("Expected price " + i, i + "3.50");
  }
  await click("Test and save draft");
  await wait("Publish #2");
  await audit(page, "policies");

  await click("Watch controls");
  await wait("Retail demo watch");
  await audit(page, "watch controls");
  await page.route(origin + "/api/run", route => {
    assert.equal(route.request().method(), "POST");
    assert.equal(route.request().postDataJSON().dryRun, true);
    const run = runs[1];
    return route.fulfill({ json: { ok: true, data: { dryRun: true, summary: {
      startedAt: run.started, finishedAt: run.finished, sourceCount: 1, itemCount: 0,
      matchedCount: 0, alertCount: 0, notificationsSuppressed: true, sourceHealth: run.health,
      errors: ["Source needs attention"]
    } } } });
  }, { times: 1 });
  await click("Run Scrape");
  await wait("Dry run · Live baselines stay unchanged");
  await wait("Numeric range · price");
  assert.doesNotMatch(await page.getByTestId("run-results").innerText(), /quiet hours/);
  await audit(page, "dry run quality checks");
  await page.getByLabel("Active profile").selectOption("configs/second.yml");
  await wait("QA Test Quote");
  await click("Validate config");
  await wait("Config looks valid");
  await click("Reviews");
  await wait("No live cases yet");
  await click("Sample inbox");
  await wait("Load the sample inbox");
  await click("Sign out");
  await wait("Sign in");
  assert.equal(new URL(page.url()).search, "");
  assert.ok(!await page.evaluate(t => JSON.stringify([localStorage, sessionStorage]).includes(t), token));
  assert.deepEqual(errors, []);
}

async function main() {
  const dir = fs.mkdtempSync(join(tmpdir(), "dashboard-smoke-"));
  let server, browser;
  try {
    fixtures(dir);
    const port = await freePort();
    // An isolated cwd keeps dotenv, all profiles, and persistent state away from the operator's data.
    server = spawn(process.execPath, [join(root, "dist/src/server.js")], {
      cwd: dir, stdio: ["ignore", "pipe", "ignore"],
      env: { NODE_ENV: "production", DASHBOARD_SECRET: token, PORT: String(port), PATH: process.env.PATH }
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Dashboard startup timed out.")), 15000);
      server.once("error", reject);
      server.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("Dashboard failed to start. Run npm run build first."));
      });
      server.stdout.once("data", () => { clearTimeout(timer); resolve(); });
    });
    browser = await chromium.launch(process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
    const page = await browser.newPage({ reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(10000);
    await exercise(page, "http://127.0.0.1:" + port);
    console.log("Authenticated dashboard workflows passed.");
  } finally {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const closed = once(server, "exit");
      server.kill();
      await closed;
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    await browser?.close();
  }
}

main().catch(error => {
  // Playwright may include input values in an error's action log.
  console.error(String(error.message).replaceAll(token, "[redacted]"));
  process.exitCode = 1;
});
