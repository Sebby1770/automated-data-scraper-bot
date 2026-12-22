/* eslint-disable @typescript-eslint/no-require-imports */
/* global module, require */
const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { readFileSync } = require("node:fs");
const { parse } = require("csv-parse/sync");

module.exports = async function exerciseBasket(page, audit) {
  const click = (s) => page.locator(s).click();
  const text = (s) => page.locator(s).textContent();
  const file = (name, value) => ({ name, mimeType: "text/plain", buffer: Buffer.from(value) });
  const download = async (s) => {
    const pending = page.waitForEvent("download");
    await click(s);
    return readFileSync(await (await pending).path(), "utf8");
  };
  await click("#open-basket");
  await page.locator("#board").waitFor();
  assert.equal(await text("#proposed"), "A$5,360.50");
  assert.equal(await text("#baseline"), "A$6,225.50");
  assert.equal(await text("#shipping"), "A$115.00");
  assert.equal(await page.locator("#flow path").count(), 8);
  await audit(page, "mixed quantity basket");
  await click("#caps button:first-child");
  assert.equal(await text("#proposed"), "A$6,225.50");
  await click("#undo");
  await click("#redo");
  assert.equal(await page.locator("#flow .destination").count(), 1);
  await click("#undo");
  await click(".destination:first-child");
  assert.equal(await page.locator(".line-row").count(), 2);
  await click("#clear-filter");
  await click(".line-row:first-child .line-name");
  assert.match(await text("#detail-costs"), /delivery share/);
  await audit(page, "basket line evidence");
  await page.keyboard.press("Escape");
  await click("#terms");
  await page.locator("#fee-0").fill("broken");
  assert.equal(await page.locator("#apply-rules").isEnabled(), false);
  await page.locator("#fee-0").fill("30");
  await audit(page, "shared freight rules");
  await click("#apply-rules");
  assert.equal(await text("#baseline"), "A$6,230.50");
  await click("#undo");
  await click("#save");
  const plan = await download("#save-plan");
  const report = await download("#summary-json");
  assert.doesNotMatch(report, /TR-1001|Coastal Trade|Alpine Direct/);
  assert.equal(JSON.parse(report).saving, 86500);
  const review = parse(await download("#review-csv"), { columns: true });
  assert.equal(review.length, 11);
  assert.equal(
    review.reduce((n, l) => n + Math.round(Number(l.ChosenFreight) * 100), 0),
    11500,
  );
  await page.keyboard.press("Escape");
  await click("#draft");
  const supplier = page.locator("#order-supplier");
  assert.equal(await supplier.locator("option").count(), 3);
  const lines = [];
  for (let i = 0; i < 3; i++) {
    await supplier.selectOption({ index: i });
    await page.locator("#order-source").fill("Sample");
    await page.locator("#order-number").fill("Order-" + i);
    lines.push(...parse(await download("#order-download"), { columns: true }));
  }
  assert.equal(new Set(lines.map((l) => l.Line)).size, 8);
  assert.equal(
    lines.reduce((n, l) => n + Math.round(Number(l.OfferFreight) * 100), 0),
    11500,
  );
  assert.equal(lines.find((l) => l.Product === "TR-1003").Quantity, "15");
  await click("#order-close");
  await page.locator("#item-0").fill("7");
  await page.locator("#item-0").press("Enter");
  assert.notEqual(await text("#proposed"), "A$5,360.50");
  await page.locator("#currency").selectOption("GBP");
  assert.match(await text("#proposed"), /£/);
  await page.locator("#currency").selectOption("AUD");
  assert.equal(await page.locator("#item-0").inputValue(), "7");
  const requests = [];
  const watch = (req) => requests.push(req.resourceType());
  page.on("request", watch);
  await click("#import-plan");
  const input = page.locator("#read-file");
  await input.setInputFiles(file("unknown.csv", "SKU,Quantity\nsecret,2"));
  await page.locator("#read-result.risk").waitFor();
  assert.equal(await page.locator("#read-apply").isDisabled(), true);
  await input.setInputFiles(file("demand.csv", "SKU,Quantity\nTR-1001,91"));
  await click("#read-apply");
  assert.equal(await text("#proposed"), "—");
  assert.match(await text("#line-caption"), /1 held/);
  assert.equal(await page.locator("#draft").isEnabled(), false);
  await click("#import-plan");
  await page.locator("#read-kind").selectOption("plan");
  await input.setInputFiles(file("basket.json", plan));
  await page.locator("#read-apply:enabled").waitFor();
  await audit(page, "saved plan preview");
  await click("#read-apply");
  assert.equal(await text("#proposed"), "A$5,360.50");
  page.off("request", watch);
  assert.deepEqual(requests, [], "Demand and saved settings must stay in memory");
};
