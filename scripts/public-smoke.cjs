/* eslint-disable @typescript-eslint/no-require-imports */
/* global require, __dirname, console, process, URL, window, document, requestAnimationFrame */
// Run without arguments for an isolated local check, or supply the GitHub Pages root URL.
const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parse } = require("csv-parse/sync");
const { parse: parseYaml } = require("yaml");
const express = require("express");
const { chromium } = require("playwright-core");

async function audit(page, screen) {
  // Run the bundled checker through Playwright. The local analysis pages disallow inline script tags.
  if (!(await page.evaluate(() => Boolean(window.axe)))) {
    await page.evaluate(readFileSync(require.resolve("axe-core/axe.min.js"), "utf8"));
  }
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 960 });
    const result = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const overflow = document.documentElement.scrollWidth - window.innerWidth;
      const { violations } = await window.axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }
      });
      return { overflow, issues: violations.map(v => [v.id, v.nodes.slice(0, 5).map(n => n.target)]) };
    });
    assert.ok(result.overflow <= 1, screen + " overflows at width " + width + " by " + result.overflow);
    assert.deepEqual(result.issues, [], screen + " accessibility at width " + width + " " + JSON.stringify(result.issues));
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  console.log("Passed desktop and mobile layout and accessibility checks for " + screen);
}

async function exerciseGates(page, corrected) {
  const click = selector => page.locator(selector).click();
  const text = async selector => (await page.locator(selector).textContent()).trim();
  const download = async selector => {
    const file = page.waitForEvent("download");
    await click(selector);
    return readFileSync(await (await file).path(), "utf8");
  };
  await click("#open-gates");
  const bars = page.locator("#bars button");
  await bars.first().waitFor();
  assert.equal(await bars.count(), 12);
  assert.equal(await text("#hold-count"), "4");
  assert.equal(await text("#pass-count"), "8");
  assert.equal(await text("#count"), "9 rows");
  assert.equal(await text("#verdict"), "Held");
  await audit(page, "quality gates");

  // Inspect the missing IDs, try a full replacement, then restore both originals.
  await click("#inspect-run");
  assert.equal(await text("#page-info"), "1–5 of 11");
  await click("#forward-page");
  assert.equal(await text("#page-info"), "6–10 of 11");
  await page.locator("#find-id").fill("volume 20");
  assert.equal(await text("#page-info"), "1–1 of 1");
  assert.match(await text("#review-rows"), /Volume 20/);
  await click("#test-fix");
  assert.equal(await text("#fix-total"), "154 → 174");
  assert.match(await text("#fix-impact"), /07, 08/);
  await audit(page, "downstream correction preview");
  await click("#dismiss-fix");
  assert.equal(await text("#hold-count"), "4");
  await click("#test-fix");
  await click("#apply-fix");
  assert.equal(await text("#hold-count"), "3");
  await click("#next-hold");
  assert.match(await text("#review-run"), /07/);
  assert.match(await text("#review-context"), /06/);
  await click("#test-fix");
  await click("#apply-fix");
  const trial = JSON.parse(await download("#save-json")).trial;
  assert.deepEqual(trial.newlyPassing, [6,7]);
  assert.deepEqual(trial.replacedRuns, [6,7]);
  assert.equal(await text("#hold-count"), "2");
  await click("#undo-trial");
  assert.equal(await text("#hold-count"), "3");
  await click("#test-fix");
  await click("#apply-fix");
  await click("#reset-trial");
  await bars.nth(5).click();
  assert.equal(await text("#hold-count"), "4");

  // When run 6 starts passing, it becomes the new baseline for run 7.
  const original = JSON.parse(await download("#save-json"));
  assert.equal(original.trial, undefined);
  assert.equal(original.input, "synthetic");
  assert.equal(original.runs.length, 12);
  assert.equal(original.runs[6].baselineRun, 5);
  assert.equal(original.runs[6].quality.status, "hold");
  await page.locator("#drop").fill("60");
  assert.equal(await text("#verdict"), "Passed");
  assert.equal(await text("#hold-count"), "2");
  assert.equal(await text("#pass-count"), "10");
  const updated = JSON.parse(await download("#save-json"));
  assert.equal(updated.runs[6].baselineRun, 6);
  assert.equal(updated.runs[6].quality.baselineCount, 9);
  assert.equal(updated.runs[6].quality.status, "pass");
  const settings = parseYaml(await download("#save-yaml")).settings;
  assert.equal(updated.contract.maxDropPercent, 60);
  assert.deepEqual(settings.sourceContracts[updated.source], updated.contract);
  await click("#reset");
  assert.equal(await text("#hold-count"), "4");

  await click("#upload");
  await page.locator("#files").waitFor();
  const file = (name, contents) => ({ name, mimeType: "text/csv", buffer: Buffer.from(contents) });
  const requests = [];
  const track = req => requests.push(req.resourceType());
  page.on("request", track);
  await page.locator("#picker").setInputFiles([
    file("private-run-1.csv", "SKU,Price\nSecretSKU1,16\nSecretSKU2,35"),
    file("private-run-2.csv", "SKU,Price\nSecretSKU1,19")
  ]);
  await page.locator("#mapping").waitFor();
  assert.equal(await page.locator("#id-field").inputValue(), "SKU");
  assert.equal(await page.locator("#metric").inputValue(), "Price");
  await audit(page, "quality gate file mapping");
  await click("#apply");
  await page.locator("#files").waitFor({ state: "hidden" });
  assert.equal(await bars.count(), 2);
  assert.equal(await page.locator("#min-items").inputValue(), "1");
  assert.equal(await text("#verdict"), "Held");
  await click("#prev");
  assert.equal(await text("#verdict"), "Passed");
  await click("#next");
  assert.equal(await text("#verdict"), "Held");
  assert.match(await text("#review-rows"), /SecretSKU2/);
  await click("#test-fix");
  await page.locator("#fix-file").setInputFiles(file("bad.csv","SKU,Other\nA,31"));
  await page.locator("#fix-error:not(:empty)").waitFor();
  assert.match(await text("#fix-error"), /Price/);
  assert.equal(await page.locator("#apply-fix").isVisible(), false);
  await page.locator("#fix-file").setInputFiles(file("private-fix.csv","SKU,Price\nSecretSKU1,19\nSecretSKU2,38"));
  await page.locator("#fix-preview").waitFor();
  await click("#apply-fix");
  assert.equal(await text("#verdict"), "Passed");
  page.off("request", track);
  assert.deepEqual(requests, [], "Replaying local files must not initiate any requests");
  const correctedReport = await download("#save-json");
  assert.doesNotMatch(correctedReport, /private-|SecretSKU/);
  assert.deepEqual(JSON.parse(correctedReport).trial.newlyPassing,[2]);
  await click("#undo-trial");
  const raw = await download("#save-json");
  assert.doesNotMatch(raw, /private-run|SecretSKU/);
  const local = JSON.parse(raw);
  assert.equal(local.input, "local");
  assert.deepEqual(local.runs.map(run => run.count), [2, 1]);
  assert.equal(local.runs[1].quality.baselineCount, 2);
  assert.ok(local.runs[1].quality.checks.some(check => check.code === "drop" && check.status === "hold"));
  await click("#clear");
  assert.equal(await bars.count(), 12);
  assert.equal(await text("#hold-count"), "4");
  assert.equal(await page.locator("#clear").isVisible(), false);
  assert.doesNotMatch(await text("body"), /SecretSKU|private-fix/);

  // Feed the actual Source Lab download back into a gate replay.
  await click("#upload");
  await page.locator("#picker").setInputFiles(["previous", "current"].map((name,i) =>
    file(i + ".csv",readFileSync(join(__dirname,"../docs/assets/catalogue-" + name + ".csv")))));
  await click("#apply");
  assert.equal(await text("#verdict"), "Held");
  assert.match(await text("#review-rows"), /Duplicate ID/);
  await click("#test-fix");
  await page.locator("#fix-file").setInputFiles(file("working-copy.json",corrected));
  await click("#apply-fix");
  assert.equal(await text("#hold-count"), "0");
  assert.equal(await text("#count"), "25 rows");
  await click("#clear");
}

async function exerciseLab(page) {
  const click = selector => page.locator(selector).click();
  const text = selector => page.locator(selector).textContent();
  const decision = async expected => assert.equal((await text("#decision")).trim(), expected);
  const file = (name, mimeType, contents) => ({ name, mimeType, buffer: Buffer.from(contents) });
  await click("#open-lab");
  await page.locator("#review").waitFor();
  await decision("Hold for review");
  assert.equal(await text("#record-total"), "29");
  assert.match(await text("#flags"), /Price/);
  assert.match(await text("#flags"), /duplicate/i);
  await audit(page, "source lab");
  await click("#gaps");
  assert.equal(await page.locator("#list button").count(), 1);
  assert.match(await text("#detail-title"), /Camp Lantern/);
  assert.equal(await text("#values .blank"), "Blank");
  await click("#edit-record");
  assert.equal(await page.locator("#edit-field").inputValue(), "3");
  await page.locator("#edit-value").fill("39.95");
  await click("#preview-edit");
  await audit(page, "edit preview");
  await click("#cancel-edit");
  assert.equal(await page.locator("#working").isVisible(), false);
  await click("#edit-record");
  await page.locator("#edit-value").fill("39.95");
  await click("#preview-edit");
  await click("#apply-edit");
  await decision("Hold for review");
  assert.equal(await page.locator("#edit-history li").count(), 1);
  await click("#inspect");
  await page.locator("#list button").nth(1).click();
  await click("#edit-record");
  assert.match(await text("#edit-context"),/row 9/);
  await click("#exclude-row");
  await click("#apply-edit");
  await decision("Checks passed");
  await click("#edit-count");
  await audit(page,"working copy history");
  const currentFile = page.waitForEvent("download");
  await click("#save-current");
  const corrected = readFileSync(await (await currentFile).path(),"utf8");
  const saved = parse(corrected,{columns:true});
  assert.equal(saved.length,25);
  assert.equal(saved.find(row => row.SKU === "TR-1003").Price,"39.95");
  assert.deepEqual(saved.filter(row=>row.SKU === "TR-1008").map(row=>row.Warehouse),["Brisbane"]);
  const currentJson = page.waitForEvent("download");
  await click("#save-current-json");
  const replayFile = readFileSync(await (await currentJson).path(),"utf8");
  assert.deepEqual(JSON.parse(replayFile),saved);
  await click("#undo-edit");
  await decision("Hold for review");
  page.once("dialog", dialog=>dialog.accept());
  await click("#reset-edits");
  assert.equal(await page.locator("#working").isVisible(), false);
  await click("#inspect");
  assert.equal(await page.locator("#list button").count(), 3);
  await click('[data-group="removed"].meter');
  assert.equal(await page.locator("#list button").count(), 2);
  await page.emulateMedia({ media: "print" });
  assert.equal(await page.locator("#field-panel").isVisible(), true);
  assert.equal(await page.locator("#record-panel").isVisible(), false);
  assert.match(await text("#summary"), /Changed 5/);
  await page.emulateMedia({ media: "screen" });

  const status = page.locator("#status");
  await status.selectOption("invalid");
  assert.equal(await page.locator("#list button").count(), 3);
  await status.selectOption("changed");
  await page.locator("#search").fill("overland");
  const match = page.locator("#list button");
  await match.click();
  assert.match(await text("#detail-title"), /Overland 2P Tent/);
  const prices = await page.locator("#values tr").filter({ hasText: "Price" }).locator("td").allTextContents();
  assert.deepEqual(prices.map(price => price.trim()), ["349.00", "299.00"]);

  // The export includes the whole comparison even when the view is filtered.
  const download = page.waitForEvent("download");
  await click("#export");
  const rows = parse(readFileSync(await (await download).path(), "utf8"), { columns: true });
  assert.equal(rows.length, 29);
  assert.equal(rows.filter(r => r.Status === "changed").length, 5);
  assert.equal(rows.filter(r => r.ID === "TR-1008" && r.Status === "invalid").length, 3);
  assert.equal(rows.find(r => r.ID === "TR-1003")["After Price"], "");
  await click('[data-case="clean"]');
  await decision("Checks passed");
  await click('[data-case="schema"]');
  await decision("Hold for review");
  assert.match(await text("#flags"), /Warehouse/);
  await click("#show-fields");
  await page.locator("#field-grid").waitFor();
  assert.match(await text("#field-grid"), /Warehouse/);
  await audit(page, "field health");
  await click("#show-records");
  await page.locator("#record-panel").waitFor();

  await click("#import");
  await page.locator("#loader").waitFor();
  await audit(page, "local comparison dialog");
  const requests = [];
  const track = req => requests.push(req.resourceType());
  page.on("request", track);
  const marker = "<b data-test-cell>Private sample</b>";
  const before = "Code,Title,Value\nP1,Local,4";
  const after = JSON.stringify([{ Code: "P1", Title: marker, Value: 5 }]);
  await page.locator("#before-file").setInputFiles(file("past.csv", "text/csv", before));
  await page.locator("#after-file").setInputFiles(file("now.json", "application/json", after));
  await page.locator("#identity").selectOption("Code");
  await click("#reverse");
  await page.locator("#identity").selectOption("Code");
  await click("#apply");
  await page.locator("#own").waitFor();
  await decision("Checks passed");
  assert.equal(await text("#record-total"), "1");
  const titles = page.locator("#values tr").filter({ hasText: "Title" }).locator("td");
  assert.deepEqual((await titles.allTextContents()).map(t => t.trim()), [marker, "Local"]);
  assert.equal(await page.locator("[data-test-cell]").count(), 0);
  const persisted = await page.evaluate(value => {
    const stores = [window.localStorage, window.sessionStorage];
    return stores.some(storage => JSON.stringify(storage).includes(value));
  }, "Private sample");
  assert.equal(persisted, false);
  page.off("request", track);
  assert.deepEqual(requests, [], "Comparing local exports must not initiate any requests");
  await click("#clear");
  await page.locator("#samples").waitFor();
  assert.doesNotMatch(await text("body"), /Private sample/);
  await click("#import");
  assert.equal(await page.locator("#before-text").inputValue(), "");
  assert.equal(await page.locator("#after-text").inputValue(), "");
  await page.locator("#before-text").fill(before);
  await page.locator("#after-text").fill("Other,Amount\nP1,8");
  assert.equal(await page.locator("#apply").isDisabled(), true);
  await click("#cancel");
  return replayFile;
}

async function exerciseSuppliers(page) {
  const click = selector => page.locator(selector).click();
  const text = selector => page.locator(selector).textContent();
  const file = (name, contents) => ({name, mimeType: "text/plain", buffer: Buffer.from(contents)});
  const download = async selector => {
    const pending = page.waitForEvent("download");
    await click(selector);
    return readFileSync(await (await pending).path(), "utf8");
  };
  await click("#open-suppliers");
  await page.locator("#scenario").waitFor();
  assert.equal(await text("#total-saving"), "A$1,114.00");
  assert.equal(await text('#filters [data-view="held"] b'), "3");
  assert.match(await text("#quote-list"), /Variant differs/);
  await audit(page, "supplier cost comparison");
  await page.locator("#ccy").selectOption("GBP");
  assert.equal(await text("#total-saving"), "£60.00");
  await page.locator("#ccy").selectOption("AUD");
  await click("#pin");
  await page.locator("#probe").press("ArrowRight");
  assert.equal(await page.locator("#units").inputValue(),"11");
  await page.locator("#age").fill("0");
  assert.equal(await text("#total-saving"), "—");
  await click('[data-view="changed"]');
  assert.equal(await text('[data-view="changed"] b'), "11");
  const comparison = JSON.parse(await download("#export-report"));
  assert.equal(comparison.newHolds, 11);
  assert.equal(comparison.pinned.held, 3);
  await click("#restore");
  await click("#unpin");
  await page.locator("#units").fill("0");
  assert.equal(await page.locator("#export-review").isDisabled(),true);
  await click("#reset-rules");
  await click('[data-view="held"]');
  assert.equal(await page.locator("#shortlist").isVisible(),false);
  await click('[data-view="switch"]');
  await click("#forward-page");
  assert.match(await text("#product"),/Field Notes/);
  await click("#back-page");
  await click("#shortlist");
  assert.match(await text("#pick-totals"),/A\$455\.00/);
  await click("#open-order");
  assert.equal(await page.locator("#order-download").isDisabled(), true);
  await page.locator("#order-source").fill("Test run");
  await page.locator("#order-number").fill("SAMPLE-51");
  await audit(page, "shortlisted order draft");
  const draft = parse(await download("#order-download"),{columns:true});
  assert.equal(draft.length,1);
  assert.equal(draft[0].Line,"TR-1001");
  assert.equal(draft[0].InvoiceTotal,"");
  assert.equal(draft[0].OfferPack,"2");
  await click("#order-close");
  await click("#increase");
  assert.equal(await page.locator("#open-order").isDisabled(),true);
  const requests=[];
  const observe=request=>requests.push(request.resourceType());
  page.on("request",observe);
  await click("#load-supply");
  const raw = readFileSync(join(__dirname,"../docs/assets/supplier-offers.csv"),"utf8")
    .replace(/^SKU,/,"Product Code,")
    .replaceAll("Overland tent","<b data-test-product>Private tent</b>");
  await page.locator("#supply-file").setInputFiles(file("private-costs.csv",raw));
  await page.locator("#column-sku").selectOption("Product Code");
  assert.equal(await page.locator("#supply-preview tbody tr").count(),10);
  await audit(page, "supplier field mapping");
  page.off("request",observe);
  assert.deepEqual(requests,[]);
  const template = await download("#columns-save");
  assert.doesNotMatch(template,/private|TR-1001/i);
  assert.equal(JSON.parse(template).columns.sku,"Product Code");
  page.on("request",observe);
  await click("#columns-reset");
  assert.equal(await page.locator("#supply-apply").isDisabled(),true);
  await page.locator("#columns-file").setInputFiles(file("mapping.json",template));
  await click("#supply-apply");
  await page.locator("#as-of").fill("2026-06-15");
  await page.locator("#search").fill("Private tent");
  assert.equal(await page.locator("#queue button").count(),1);
  assert.equal(await page.locator("[data-test-product]").count(),0);
  assert.match(await text("#product"),/Private tent/);
  assert.equal(await text("#total-saving"),"A$1,114.00");
  await click("#shortlist");
  page.off("request",observe);
  assert.deepEqual(requests,[],"Local supplier quotes must never be transmitted");
  const report = await download("#export-report");
  assert.doesNotMatch(report,/private|TR-1001|coastal trade/i);
  assert.equal(JSON.parse(report).input,"local");
  const review = parse(await download("#export-review"),{columns:true});
  assert.equal(review.length,39);
  assert.equal(review.filter(line=>line.Shortlisted==="Yes").length,1);
  await click("#plan-basket");
  const planner = page.frameLocator("#basket-window iframe");
  await planner.locator("#board").waitFor();
  assert.match(await planner.locator("#line-caption").textContent(), /^1 requested/);
  assert.match(await planner.locator("#products").textContent(), /Private tent/);
  assert.equal(await planner.locator("[data-test-product]").count(), 0);
  assert.equal(await planner.locator("#proposed").textContent(), "A$3,035.00");
  await planner.locator("#item-0").fill("5");
  await planner.locator("#item-0").press("Enter");
  await planner.locator("#stress-view").click();
  assert.match(await planner.locator("#change-rows").textContent(), /Private tent/);
  assert.equal(await planner.locator("[data-test-product]").count(), 0);
  await planner.locator("#plan-view").click();
  assert.equal(await planner.locator("#item-0").inputValue(), "5");
  await click("#close-basket");
  await page.locator("#basket-window iframe").waitFor({state:"detached"});
  assert.equal(await page.locator("#units").inputValue(),"10");
  await click("#clear-supply");
  assert.doesNotMatch(await text("body"), /Private tent|private-costs/);
  assert.equal(await page.locator("#search").inputValue(),"");
  assert.equal(await page.locator("#open-order").isEnabled(),false);
}

async function exercise(page, root) {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => {
    if (response.status() >= 400) errors.push([response.status(), new URL(response.url()).pathname]);
  });
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === root.origin && request.method() === "GET") return route.continue();
    errors.push("Unexpected request outside the static site");
    return route.abort();
  });
  await page.goto(root.href);
  await page.locator(".replay-link").waitFor();
  await audit(page, "watch desk");
  await require("./basket-smoke.cjs")(page, audit);
  await page.goto(root.href);
  await require("./stress-smoke.cjs")(page, audit);
  await page.goto(root.href);
  await exerciseSuppliers(page);
  await page.goto(root.href);
  const corrected = await exerciseLab(page);
  await page.goto(root.href);
  await exerciseGates(page,corrected);
  await page.goto(root.href);
  await page.locator('[data-copies="1"]').click();
  assert.equal(await page.locator("#mini-label").textContent(), "Extra cost");
  assert.equal(await page.locator("#mini-total").textContent(), "£7.50");
  await page.locator('[data-copies="2"]').click();
  await page.locator("#open-quote").click();
  await page.locator("#calculator").waitFor();
  assert.equal(await page.locator("#difference").textContent(), "£0.00");
  assert.equal(await page.locator("#status").textContent(), "Break-even");
  await page.locator("#reset").click();
  assert.equal(await page.locator("#difference").textContent(), "£60.00");
  await audit(page, "quote comparison");
  await page.locator("#apply").click();
  assert.equal(await page.locator("#balance").textContent(), "£55.00");
  const quoted = page.waitForEvent("download");
  await page.locator("#download").click();
  const [receipt] = parse(readFileSync(await (await quoted).path(), "utf8"), { columns: true });
  assert.equal(receipt.InvoiceTotal, "265");
  assert.equal(receipt.InvoiceSaving, "55");
  await page.locator("#adjustment").fill("-3.50");
  await page.locator("#adjustment").press("Enter");
  assert.equal(await page.locator("#balance").textContent(), "£63.50");
  await page.locator('[data-preset="pack"]').click();
  assert.equal(await page.locator("#offer-total").textContent(), "£291.00");
  assert.equal(await page.locator("#status").textContent(), "Extra cost");
  await page.locator("#less").click();
  assert.equal(await page.locator("#difference").textContent(), "£39.00");
  assert.equal(await page.locator("#receipt-state").textContent(), "Quote");
  await page.locator('[data-preset="edition"]').click();
  assert.equal(await page.locator("#status").textContent(), "On hold");
  assert.equal(await page.locator("#download").isDisabled(), true);
  await page.locator('[data-preset="freight"]').click();
  assert.equal(await page.locator("#apply").isDisabled(), true);
  await page.locator("#offer-freight").fill("0");
  assert.equal(await page.locator("#difference").textContent(), "£75.00");
  await page.locator("#reset").click();
  await page.locator("#chart").click({ position: { x: 58, y: 80 } });
  assert.equal(await page.locator("#quantity").inputValue(), "1");
  await page.goto(root.href);
  await page.locator(".replay-link").click();
  await page.locator("#simulation").waitFor();
  const text = selector => page.locator(selector).textContent();
  const click = selector => page.locator(selector).click();
  const metrics = () => page.locator(".stats strong").allTextContents();
  assert.equal(await page.locator("#matrix i").count(), 100);
  assert.deepEqual(await metrics(), ["15", "12/12", "80%", "100%"]);
  await audit(page, "buying desk");
  await click("#next");
  assert.equal(await page.locator("#offers tr").count(), 5);
  await click('[data-price="35"]');
  assert.deepEqual(await metrics(), ["40", "12/12", "30%", "100%"]);
  await click('[data-price="20"]');
  assert.deepEqual(await metrics(), ["10", "9/12", "90%", "75%"]);
  await click('#views [data-view="missed"]');
  const missed = await page.locator("#offers tr").evaluateAll(rows => rows.map(r => r.dataset.event));
  assert.deepEqual(missed, ["E001", "E003", "E006"]);
  const offer = page.locator("#offers a").first();
  await offer.press("Enter");
  await page.locator("#case").waitFor();
  const link = page.url();
  assert.match(link, /view=missed#E001$/);
  assert.equal(await text("#book"), "Field Notes");
  assert.equal(await page.locator("#compare-quote").getAttribute("href"), "./quotes.html?event=E001");
  assert.equal(await text("#price"), "£24.50");
  await page.locator("#disposition").selectOption("Assigned");
  await page.locator("#owner").fill("Sample buyer");
  const note = "Check delivery, then confirm";
  await page.locator("#note").fill(note);
  await click("#decision button");
  await page.locator("#case").waitFor({ state: "hidden" });
  await page.waitForFunction(() => !window.location.hash);
  await page.goto(link);
  await page.reload();
  await page.locator("#case").waitFor();
  assert.equal(await page.locator("#note").inputValue(), note);
  await page.keyboard.press("Escape");
  await page.locator("#case").waitFor({ state: "hidden" });
  await page.locator("#review-state").selectOption("Assigned");
  assert.equal(await page.locator("#offers tr").count(), 1);
  const download = page.waitForEvent("download");
  await click("#export");
  const rows = parse(readFileSync(await (await download).path(), "utf8"), { columns: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Event, "E001");
  assert.equal(rows[0].Reviewer, "Sample buyer");
  assert.equal(rows[0].Note, note);
  assert.equal(rows[0].Disposition, "Assigned");
  await click("#use-replay");
  assert.equal(await page.locator("#avoided").inputValue(), "30");
  assert.match(await text("#replay-time"), /90 minutes saved/);
  for (let i = 0; i < 4; i++) await click("#step");
  assert.equal(await page.locator("#step").isDisabled(), true);
  assert.match(await text("#trace"), /Two destinations confirmed/);
  await click("#restart");
  assert.equal(await page.locator("#trace li").count(), 1);
  assert.deepEqual(errors, []);
  console.log("Public quality gates, snapshot checks, replay, review, export, calculator and recovery drill passed.");
}

async function main() {
  let server, browser;
  try {
    let target = process.argv[2];
    if (!target) {
      const app = express();
      const path = "/automated-data-scraper-bot/";
      app.use(path, express.static(join(__dirname, "..", "docs")));
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      target = "http://127.0.0.1:" + server.address().port + path;
    }
    browser = await chromium.launch(process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
    const page = await browser.newPage({ reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(15000);
    await exercise(page, new URL(target));
  } finally {
    await browser?.close();
    server?.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
