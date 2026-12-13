/* eslint-disable @typescript-eslint/no-require-imports */
/* global require, __dirname, console, process, URL, window, document, requestAnimationFrame */
// Run without arguments for an isolated local check, or supply the GitHub Pages root URL.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parse } = require("csv-parse/sync");
const express = require("express");
const { chromium } = require("playwright-core");

async function audit(page, screen) {
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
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
  console.log("Public replay, review, export, calculator and recovery drill passed.");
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
