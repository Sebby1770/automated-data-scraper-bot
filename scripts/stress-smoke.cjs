/* eslint-disable @typescript-eslint/no-require-imports */
/* global module, require, Event, URL, window */
const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { readFileSync } = require("node:fs");
const { parse } = require("csv-parse/sync");

module.exports = async function exerciseStress(page, audit) {
  const click = (s) => page.locator(s).click();
  const text = (s) => page.locator(s).textContent();
  const download = async (s) => {
    const pending = page.waitForEvent("download");
    await click(s);
    return readFileSync(await (await pending).path(), "utf8");
  };
  await click("#open-stress");
  await page.locator("#stress-board").waitFor();
  assert.equal(await text("#trial-total"), "A$5,580.00");
  assert.equal(await text("#coverage"), "3/3 covered");
  assert.equal(await page.locator("#delay-days button").count(), 15);
  assert.equal(await page.locator("#delay-days .blocked").count(), 8);
  assert.equal(await text("#change-filters [data-filter=moved] b"), "4");
  assert.equal(await text("#change-filters [data-filter=cost] b"), "6");
  await audit(page, "supplier outage and quote renewals");

  const requests = [];
  // Chromium can request the favicon again on a same-page hash change.
  const icon = new URL("./assets/mark.png", page.url()).href;
  const track = (request) => {
    if (request.method() === "GET" && request.url() === icon) return;
    requests.push(request.resourceType());
  };
  page.on("request", track);
  await click("#use-reserve");
  assert.equal(await page.locator("#budget").inputValue(), "5637.50");
  await click("#outages button:nth-child(2)");
  assert.equal(await text("#budget-feedback"), "At budget");
  await page.locator("#budget").fill("5,400");
  assert.equal(await page.locator("#trial-files").isDisabled(), true);
  await page.locator("#budget").fill("5400");
  assert.equal(await text("#budget-feedback"), "A$237.50 over budget");
  assert.equal(await page.locator("#outages .over").count(), 3);
  await click("#trial-files");
  const summary = await download("#summary-stress");
  assert.doesNotMatch(summary, /TR-1001|Coastal Trade|Alpine Direct|tent|Cedar/i);
  assert.equal(JSON.parse(summary).outageBudget, 563750);
  assert.equal(JSON.parse(summary).budget, 540000);
  const csv = parse(await download("#csv-stress"), { columns: true });
  assert.equal(csv.length, 18);
  assert.equal(csv[2].NewlyUnavailableSupplier, "Coastal Trade");
  assert.equal(csv[2].Delta, "277.00");
  const plan = await download("#scenario-file");
  assert.equal(JSON.parse(plan).version, 2);
  assert.deepEqual(JSON.parse(plan).settings.unavailable, ["Coastal Trade"]);
  await page.keyboard.press("Escape");
  await click("[data-filter=moved]");
  assert.equal(await page.locator(".change-row").count(), 2);
  // Printing the comparison must ignore active filters and clean up afterward.
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  assert.equal(await page.locator("#print-brief table:first-of-type tbody tr").count(), 8);
  assert.match(await text("#print-brief"), /A\$237.50 over budget/);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  assert.equal(await text("#print-brief"), "");
  await click("#renewal-list details:first-child summary");
  await page.locator("#renewal-list details:first-child p").waitFor();
  assert.match(await text("#renewal-list"), /Insulated bottle/);
  const calendar = await download("#save-calendar");
  assert.equal(calendar.match(/BEGIN:VEVENT/g).length, 7);
  assert.match(calendar, /DTSTART;VALUE=DATE:20260621/);

  await click("#delay-days button:nth-child(8)");
  assert.equal(await text("#trial-total"), "Incomplete");
  assert.equal(await page.locator("#apply-trial").isDisabled(), true);
  await click(".change-row:first-child summary");
  await page.locator(".change-row .breakdown").waitFor();
  assert.match(await text(".change-row:first-child"), /Insulated bottle.*older than the age limit/);
  await audit(page, "delayed order with a held price");
  await click("#customize");
  await click("#trial-reset");
  await page.locator("#trial-vendors label", { hasText: "Alpine Direct" }).click();
  await page.locator("#trial-vendors label", { hasText: "Coastal Trade" }).click();
  await page.locator("#trial-date").fill("2026-06-16");
  await page.locator("#trial-limit").selectOption("1");
  await audit(page, "custom contingency preview");
  await click("#try-scenario");
  assert.equal(await text("#trial-total"), "A$6,225.50");
  await click("#plan-view");
  assert.equal(await text("#proposed"), "A$5,360.50");
  await click("#stress-view");
  assert.equal(await text("#trial-total"), "A$6,225.50");
  await click("#apply-trial");
  assert.equal(await text("#proposed"), "A$6,225.50");
  assert.match(await text("#mode-note"), /Alpine Direct/);
  assert.match(await text("#rule-summary"), /2026-06-16/);
  await click("#undo-trial");
  assert.equal(await text("#proposed"), "A$5,360.50");
  await click("#import-plan");
  await page.locator("#read-kind").selectOption("plan");
  await page.locator("#read-file").setInputFiles({
    name: "plan.json",
    mimeType: "application/json",
    buffer: Buffer.from(plan),
  });
  await click("#read-apply");
  assert.equal(await text("#proposed"), "A$5,637.50");
  assert.doesNotMatch(await text("#flow"), /Coastal Trade/);
  await click("#restore-suppliers");
  assert.equal(await text("#proposed"), "A$5,360.50");
  await page.locator("#currency").selectOption("GBP");
  await click("#stress-view");
  assert.equal(await page.locator("#budget").inputValue(), "");
  assert.equal(await page.locator("#use-reserve").isVisible(), false);
  assert.equal(await page.locator("#outages .blocked").count(), 1);
  await click("#outages .blocked");
  assert.match(await text(".change-row:first-child"), /No supplier/);
  assert.equal(await page.locator("#apply-trial").isEnabled(), false);
  assert.equal(await text("#trial-total"), "Incomplete");
  page.off("request", track);
  assert.deepEqual(requests, [], "Comparison, imports, and exports must stay in this tab");
};
