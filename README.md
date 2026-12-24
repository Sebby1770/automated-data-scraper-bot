# Automated Data Scraper Bot

[Visit the website and try the interactive watch desk](https://sebby1770.github.io/automated-data-scraper-bot/)

[Stress test a basket](https://sebby1770.github.io/automated-data-scraper-bot/basket.html#stress) · [Sample comparison (PDF)](docs/assets/sample-comparison.pdf) · [Test an outage or delay](#stress-test-a-basket)

[Plan a mixed basket](https://sebby1770.github.io/automated-data-scraper-bot/basket.html) · [Compare supplier limits](#basket-planner) · [Replay a saved basket offline](#offline-basket-replay)

[Investigate held runs in Quality Gates](https://sebby1770.github.io/automated-data-scraper-bot/gates.html) · [Replay offline](#replay-offline) · [Configure live checks](#configure-a-source)

[Compare two saved scrapes in Source Lab](https://sebby1770.github.io/automated-data-scraper-bot/lab.html) · [Run an offline quality check](#source-lab)

[Rank supplier exports](https://sebby1770.github.io/automated-data-scraper-bot/suppliers.html) · [Supplier desk guide](#supplier-desk) · [Compare two quotes](https://sebby1770.github.io/automated-data-scraper-bot/quotes.html) · [Track purchase outcomes](#purchase-outcomes)

[Open the buying demo](https://sebby1770.github.io/automated-data-scraper-bot/replay.html) · [Executive plan](strategy/Executive-plan.pdf) · [Pilot guide](strategy/PILOT.md) · [Recovery guide](strategy/RECOVERY.md)

**Next six months** · [Growth plan](strategy/GROWTH.md) · [Executive brief](strategy/Growth-brief.pdf) · [Prioritised backlog](strategy/Growth-backlog.csv)

[![CI](https://github.com/Sebby1770/automated-data-scraper-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/Sebby1770/automated-data-scraper-bot/actions/workflows/ci.yml)
![Version](https://img.shields.io/badge/version-0.6.0-teal)
![Node](https://img.shields.io/badge/node-%3E%3D22.14-339933)

Config-driven bot and visual dashboard for watching retail listings, housing feeds, stock quotes, and JSON APIs, then notifying you through Discord, Telegram, or Slack when a rule matches.

The public GitHub Pages site runs in your browser. The private buying desk runs on a persistent Node host. Use Node 24 for development and deployment. Keep that service behind HTTPS and limit network access to your team.

## Quality gates

The runner checks each source after parsing and before it updates price history or evaluates alert rules. If the checks fail, that source contributes no new observations or alerts for this run. Other sources continue. A hold does not cancel previously queued messages. The runner records the decision and check results. It does not save held rows for later delivery.

### Try the replay

Open [Quality gates](https://sebby1770.github.io/automated-data-scraper-bot/gates.html). The 12 synthetic catalogue runs contain 211 rows. With the starting settings, four runs are held and 57 rows stay out of rule evaluation.

1. Select run 6. A drop from 20 rows to 9 exceeds the 30% limit. Run 7 still compares its 12 rows against run 5's accepted count of 20.
2. Move the drop limit to 60%. Both runs now pass and run 7 compares against run 6. The high price in run 3 and the duplicate ID in run 9 still cause holds.
3. Choose **Load my files** to replay 2–12 saved CSV or JSON exports. Put them in chronological order, then select an ID column and an optional numeric column. Each export uses the [Source Lab file limits](#comparison-rules). Imported files stay in this tab. Only the sample uses illustrative book prices.

The replay treats the selected ID as a trimmed, case-sensitive identifier and converts plain numeric strings in the selected measurement column. It models these checks on exported records. It cannot test your live parser, delivery settings or source freshness. Configure equivalent identity fields and numeric transforms in the live source. Check that both produce the same values. **Export report** includes the settings, run numbers, baselines, counts and check results. Filenames and record values are omitted.

### Investigate a hold

Choose **Inspect records** on run 06. The 11 missing titles came from run 05, the last accepted baseline. Search for `Volume 20` to see its old price. **Next hold** jumps between problems. Run 09 has two rows with the same title. Both are flagged for inspection, while the uniqueness check counts one excess copy. Missing IDs provide context for the volume check. They do not trigger a hold on their own.

Choose **Test corrected sample** on run 06. The second synthetic export would bring the total available to rules from 154 to 174. Runs 07 and 08 would now use run 06 as their baseline. **Use in replay** applies that change only in this tab. Restore individual runs in reverse order or restore all. The trial comparison uses the current limits on both the original and working series. Its JSON report records the affected run numbers and aggregate changes under `trial`.

For local data, inspect the affected rows, [edit a working copy](#edit-a-working-copy) in Source Lab and use **Test replacement** on the original run. Choose a complete corrected export. Review every new hold before applying it. Nothing is sent between tabs. Leaving or clearing the replay discards the trial.

### Replay offline

From the project root with dependencies installed, run this example. The first export passes. The second has a duplicate SKU and a missing price, so the command exits with code 1.

```bash
npm run --silent gates -- --settings docs/assets/catalogue-checks.yml --key SKU \
  docs/assets/catalogue-previous.csv docs/assets/catalogue-current.csv
```

Use **Save YAML** in Quality Gates for your own settings. Supply the exported fragment (up to 64 KiB) and 2–12 local CSV or JSON files in chronological order. The first export must contain the configured fields. Later runs with missing values face the same checks as in the browser. Use `--source` to select among multiple contracts. The numeric field comes from the contract. An optional `--metric` must match it.

Add `--json` for the same aggregate report as the browser. The command reads regular files locally and exits with 0 when all runs pass, 1 when any run is held and 2 for an input error. It leaves live baselines and delivery queues untouched.

### Configure a source

**Save YAML** produces a settings fragment. Merge its source entry into your private profile under `settings.sourceContracts` and preserve the rest of your configuration. For example, this fragment fits the existing retail demo.

```yaml
settings:
  sourceContracts:
    retail-demo-books:
      minItems: 5
      maxDropPercent: 30
      requiredFields: [title]
      numericRanges:
        price: { min: 1, max: 100 }
```

| Setting | Decision |
| --- | --- |
| `minItems` | At least this many records must parse. Defaults to one. |
| `maxDropPercent` | A drop **at or above** the configured whole percentage (1–100) from the last accepted run holds the source. With 20 previous rows and a 30% threshold, 14 is held and 15 passes the volume check. |
| `numericRanges` | Check up to 32 numeric fields. Each range accepts a minimum, maximum or both, including the endpoints. Missing values and strings fail. |
| `requiredFields` | Every row must contain the listed fields. Blank strings fail. |

A configured contract also checks for duplicate item IDs. The drop and range limits are optional. Existing watches keep their previous limits. The first run after installation or upgrade has no stored count. A drop check waits for a positive baseline while other checks still apply.

### Operate and recover

**Operations → Incident history** groups consecutive holds and failures for each source across up to 200 loaded runs. Jump to the first issue, latest problem or first confirmed recovery. Missing checks and unknown results count as gaps. Only a confirmed pass closes an incident. Open durations stop at the last confirmed issue. The actual start may predate the loaded history.

**Download all incidents** saves a JSON summary with dates, causes and counts, including whole batches held back. Source aliases are local to that export. Record text, original IDs, filenames and raw errors stay out of the summary.

Use a dry run in **Watch controls** for an approved profile. A dry run may fetch the configured sources. It reads the current baseline without replacing it. On a live run, **Operations** shows each source's history. Select a point to inspect its checks, previous count and any recovery. Only an accepted live result can update the count stored in `operations.sqlite`, scoped by workspace, profile and source ID. A failed fetch leaves the prior count intact.

For a persistent drop, compare two complete exports in [Source Lab](https://sebby1770.github.io/automated-data-scraper-bot/lab.html) and verify the change with the provider. If the catalogue has legitimately shrunk, review the minimum and percentage together, test the new limits and check the next accepted live run. Use a distinct source ID when replacing a feed with an unrelated dataset. The [recovery guide](strategy/RECOVERY.md) covers backup and retention.

## Source Lab

Compare two exports before acting on a change. Open [Source Lab](https://sebby1770.github.io/automated-data-scraper-bot/lab.html) and try **Supplier update**. In this synthetic catalogue the Overland tent falls from 349.00 to 299.00. The lantern loses its price and the daypack appears twice. **See new blanks** and **See unmatched** take you straight to the affected records. Select **Corrected file** to see the result after the supplier resolves both problems. **Missing column** shows how the checks catch a lost Warehouse field.

To compare your own data, choose **Compare my files**. Paste or drop two CSV or JSON exports and select a stable identifier present in both. For example, save two readings exports from the [watch desk](https://sebby1770.github.io/automated-data-scraper-bot/#watch-desk) with the same filters, then choose a unique title or observation. The browser reads your files in memory. Clear the comparison with **Clear files**. The printable summary contains counts and field profiles. **Export all CSV** includes the original values from both snapshots regardless of filters. Protect these files as you would the original data.

### Edit a working copy

1. In **Supplier update**, use **See new blanks** and **Edit current row**. Preview `39.95` for the sample lantern price, then apply it. The duplicate still needs review.
2. Choose **See unmatched**. Select the Sydney daypack on original data row 9. Preview excluding that duplicate and check the decision before applying. The Brisbane row remains. For your own files, confirm the right value or duplicate with your source before changing anything.
3. Review the edit history, undo the last change or reset all. Previous-only records stay read-only. The original files stay intact.
4. Save the current copy before leaving. **Download JSON** keeps the compared cell text, including negative values and leading zeroes, as strings. **Download CSV** adds an apostrophe before spreadsheet-sensitive values. Both downloads contain all current records, including private data. The comparison CSV is a separate report.

To reproduce the complete workflow, load [the previous catalogue](docs/assets/catalogue-previous.csv) and [the current catalogue](docs/assets/catalogue-current.csv) into Quality Gates. Put the previous file first. Choose `SKU` and `Price`. Test the downloaded JSON as the second run. With the default local limits, the corrected 25-row run passes.

### Offline command

With Node 24 and dependencies installed, try the same comparison from the project root. The two examples deliberately produce a hold and exit with code 1.

```bash
npm run --silent snapshots -- docs/assets/catalogue-previous.csv docs/assets/catalogue-current.csv --key SKU
npm run --silent snapshots -- docs/assets/catalogue-previous.csv docs/assets/catalogue-current.csv --key SKU --json
```

Use `--json` for counts, reasons and field profiles without record contents. Use `--csv` for the full comparison. Spreadsheet-sensitive values receive a protective apostrophe. The command reads regular local files and makes no network requests.

| Exit | Meaning | Action |
| --- | --- | --- |
| 0 | Checks passed | Inspect material value changes before relying on them. |
| 1 | Hold | Check the reasons and compare with a trusted export. |
| 2 | Input error | Correct the command, encoding or file structure. |

### Comparison rules

- Use UTF-8 CSV with unique headers or JSON arrays of flat objects. Each file supports 512 KiB, 2,000 records, 40 fields and 4,096 characters per cell. Use strings for long numeric identifiers.
- Key matching trims outer whitespace and respects case. Shared values compare as text. Renamed or missing fields appear in **Field health**. New columns alone do not count as changes to every record.
- Ambiguous keys remain unmatched on both sides. The sample has 24 previous rows and 26 current rows. There are 29 comparison entries because the three rows for the duplicate SKU remain separate.
- Hold conditions include an empty baseline, an unavailable key, blank or duplicate IDs, lost columns, newly incompatible value types, new gaps in a previously complete field, and a row count drop of at least 25%. A format check alone cannot confirm the accuracy of a price.

Source Lab operates on saved files. A hold leaves running schedules, source configuration and delivery settings untouched. Use exports you have permission to process. If a site denies access, stop collection and request an approved feed.

## Try the buying decision

The [synthetic catalogue](docs/assets/pricing-replay.csv) contains 100 offers. Compare each ceiling against the same 12 independently labelled opportunities. [Open a missed event](https://sebby1770.github.io/automated-data-scraper-bot/replay.html?limit=20&base=35&view=missed#E001) to see why the cheaper rule can cost a sale.

| Ceiling | To review | Eligible found | Missed | Precision |
| --- | ---: | ---: | ---: | ---: |
| £35 | 40 | 12 | 0 | 30% |
| £25 | 15 | 12 | 0 | 80% |
| £20 | 10 | 9 | 3 | 90% |

The numbers demonstrate the rules on fixed examples. Customer outcomes still need a measured pilot. Public review notes persist in that browser, so use fictitious examples. The calculator and failure walkthrough are simulations.

```bash
npm ci
npm run replay -- --ceiling 25 --baseline 35 --summary
npm run replay -- --benchmark
npm run pilot
```

Replay uses the production rule evaluator and a fixed clock. The benchmark measures in-memory rule evaluation at three batch sizes. The pilot report requires separate operating evidence before it can recommend sponsor review.

## Basket planner

Use the [Basket planner](https://sebby1770.github.io/automated-data-scraper-bot/basket.html) when products need different quantities or suppliers charge for delivery once per order. The [Supplier desk](https://sebby1770.github.io/automated-data-scraper-bot/suppliers.html) still compares individual products. Its **Plan a basket** button opens the planner with the loaded quotes, review date, age limit and selected quantity. If you shortlisted products, those SKUs form the initial basket. Edits in the planner stay separate from the desk.

### Try the example

The synthetic basket requests eight outdoor products in AUD on 15 June 2026. Each supplier has one fixed delivery fee. Select a supplier limit to see how the assignments change.

| Maximum suppliers | Suppliers used | Delivered cost | Saving against current |
| ---: | ---: | ---: | ---: |
| 1 | 1 | A$6,225.50 | A$0.00 |
| 2 | 2 | A$5,681.00 | A$544.50 |
| 3 | 3 | A$5,360.50 | A$865.00 |
| 4 | 3 | A$5,360.50 | A$865.00 |

With three suppliers, the estimate includes A$5,245.50 of goods and A$115 of delivery. A fourth supplier provides no further saving. Select a supplier in **Order split** to filter the lines. Open a product to inspect quotes, pack rounding, allocated delivery and current costs. A particular line can cost more when grouping products lowers the total.

### Plan your own order

1. Use **Load quotes** and follow the [supplier file format](#load-quotes). Choose one currency. Local files start at one unit per product, a 14-day maximum quote age and today’s UTC date. Check the review date before relying on a saved export.
2. Set units on each line or choose **Load demand or plan** to preview a CSV or flat JSON export with `SKU` and `Quantity`. Use whole numbers from 0 to 10,000. Zero omits a product. A demand import replaces the entire quantity list, including zeroing omitted products. Blank, unknown and repeated SKUs cause an error.
3. Open **Edit rules & fees**. Leave a fee blank to keep each quoted line cost. Enter one fixed amount to replace line freight for a supplier. Zero explicitly confirms free delivery. The fee applies once when that supplier is used in the current or proposed basket. Enter prices on a consistent tax basis. Supply a fixed fee only if the supplier has confirmed it for the basket.
4. Inspect **Held** and any unavailable supplier limits. The planner assigns an entire SKU to one supplier. A valid current quote alone can fill a product. A missing, ambiguous or invalid current quote puts it on hold. Held products stay outside both cost totals and block order drafts. An infeasible supplier limit yields no proposed cost.
5. **Save & export** offers a reusable plan, a full CSV review or an aggregate JSON summary. The saved plan contains SKU overrides, supplier fees and settings. Reload the quotes separately before applying it. The summary uses integer minor units and omits product and supplier names. Plan, review and order files can contain private details. Save downloads before clearing, closing the embedded planner or leaving the page.
6. **Prepare orders** builds estimates for all planned products, including those kept with their current supplier. Enter a source and separate order number for each supplier. Preview each file in the [private Outcomes workspace](#record-a-purchase). Invoice and case fields are blank. No order is placed.

Currency views have independent quantities and up to 30 undo steps in memory. The planner supports up to 10 distinct suppliers per currency, including suppliers on omitted rows. Use consistent supplier names and capitalisation. The planner checks up to 2,000 quote rows and 512 KiB per input file.

### Calculation and audit

The planner tests eligible assignments using dynamic programming. For each product it keeps the lowest cost for each set of suppliers used so far. Adding the next product charges a supplier’s shared fee only when that supplier first enters the set. Ties favour fewer switches, then fewer suppliers. The result is the lowest cost within the stated constraints. It assumes independent product lines, whole packs, and either per-line freight or a fixed fee per supplier. It does not model volume discounts, shipping thresholds or split fulfilment of one SKU.

To reconcile totals, shared delivery is allocated across a supplier’s products in proportion to goods cost. A zero-value order splits delivery equally. Remaining cents go to the largest fractional remainders, with SKU as the tiebreaker. The CSV and ledger drafts use the same allocation.

### Stress test a basket

Open the [stress test](https://sebby1770.github.io/automated-data-scraper-bot/basket.html#stress) or choose **Stress test** in a basket you have already prepared. The original plan is the optimised order visible in **Basket**. All scenarios keep quantities, currency, freight rules and maximum quote age fixed.

In the synthetic eight-product example, the original order costs A$5,360.50 on 15 June 2026. Each test removes one selected supplier and solves the entire order again.

| Unavailable supplier | Products reassigned | Delivered cost | Increase |
| --- | ---: | ---: | ---: |
| Alpine Direct | 4 | A$5,580.00 | A$219.50 |
| Coastal Trade | 2 | A$5,637.50 | A$277.00 |
| Trailworks | 2 | A$5,460.50 | A$100.00 |

Choose **Use as budget** to set the smallest amount that covers the original and all individual outages on the same date. The sample needs A$5,637.50. The suggestion disappears if any outage leaves the order incomplete. A budget flags overruns and never removes products. Test simultaneous outages separately in **Custom scenario**.

1. Pick **Coastal Trade**. The inner ring shows original product counts and the outer ring shows the trial. Under **Plan comparison**, expand the lantern to check the new packs and delivery cost. The [sample brief](docs/assets/sample-comparison.pdf) shows all eight lines.
2. Pick **22 June** in **Order date**. The bottle’s 7 June reference is past the 14-day age limit. Select **Unassigned** and expand the row. Every date checks the original basket independently using the supplied quotes. Prices and stock are held fixed. A future observation in the file becomes eligible on its observation date. Confirm prices and availability before ordering.
3. Choose **Custom scenario** to combine a date, supplier limit and multiple unavailable suppliers. Tick suppliers to remove them from new orders. Their current quotes remain required as price references. **Reset to original** in the dialog clears trial edits. **Compare** previews changes without touching the original.
4. Select **Use this plan** to apply a complete scenario. **Undo** restores the prior basket. **Restore all** makes all suppliers available while keeping the other settings. An order with an invalid reference, a product without an eligible supplier or an infeasible limit cannot be applied. No order is sent.

**Quote renewals** groups the original basket’s valid current and chosen quotes by their last usable day, the earlier of expiry and observation plus maximum age. Dates are inclusive in UTC. **Download calendar** saves a private iCalendar file with one all-day event per date. It contains product and supplier names. Importing the file creates a static calendar snapshot. Replace it after changing the basket.

**Export & print** offers a private comparison of all requested products even when the screen is filtered. The selected plan saves the rules and quantities for replay. Plans with unavailable suppliers use version 2 and require exact supplier names after trimming. Other plans retain version 1. Load quotes separately. Standard CSV and aggregate JSON reports cover the original, each single outage and up to 14 daily delays. CSV names each newly unavailable supplier. JSON omits supplier and product identifiers. Both reports and the printout include any entered budget. The budget stays out of saved plans. All browser calculations use local files in memory.

### Offline basket replay

The repository includes [quotes](docs/assets/supplier-offers.csv), a [saved plan](docs/assets/basket-plan.json) and [demand](docs/assets/basket-demand.csv). With dependencies installed, run from the project root.

```bash
npm run --silent basket -- --plan docs/assets/basket-plan.json \
  --demand docs/assets/basket-demand.csv --json docs/assets/supplier-offers.csv
```

Omit `--demand` to use the saved quantities. Pass `--mapping columns.json` for custom quote headers. Without `--json` the command prints a text summary. Exit 0 indicates a complete plan, 1 indicates held products or no feasible order, and 2 indicates invalid input. No live data, credentials or service access are required.

Run the same outage and delay checks offline with an optional budget in the plan currency.

```bash
npm run --silent basket -- --stress --budget 5400.00 \
  --plan docs/assets/basket-plan.json docs/assets/supplier-offers.csv
```

This example exits 0 because the original basket fits the budget. All three single outages exceed it. In stress mode, exit 1 means the **original** basket is incomplete or over budget. Hypothetical results do not affect the exit code. Exit 2 indicates invalid input. Add `--json` for the browser’s aggregate report, with money in integer minor units. An incomplete order has a null total, and cost changes are null unless both baskets are complete.

## Supplier desk

Open the [Supplier desk](https://sebby1770.github.io/automated-data-scraper-bot/suppliers.html) to rank saved offers. The [sample file](docs/assets/supplier-offers.csv) contains 39 synthetic quotes across 14 products. On 15 June 2026 with ten units per product and a 14-day age limit, seven switches would lower cost, four products would stay with the current supplier and three would need review. These are estimates.

| Currency | Products compared | Current cost | Best eligible cost | Potential saving |
| --- | ---: | ---: | ---: | ---: |
| AUD | 9 | A$10,212 | A$9,098 | A$1,114 |
| GBP | 2 | £540 | £480 | £60 |

Choose **Pin scenario** and increase quantity to 11. For the Overland tent, Coastal Trade now needs six two-unit packs. Alpine Direct can supply exactly 11 and becomes cheaper. **Changed** finds products where the decision or chosen alternative changes. The pinned savings comparison counts only products eligible on both sides. Select a product to inspect the arithmetic, source rows and reasons for excluding any quotes.

### Load quotes

Choose **Load quotes** to read one local UTF-8 CSV or flat JSON array. Use the [Source Lab file limits](#comparison-rules). Map the columns, inspect up to ten rows, then save the version 1 mapping to reuse on another file. A mapping contains column names. Keep it private if those names are sensitive. The next file must contain each mapped header exactly.

| Columns | Meaning |
| --- | --- |
| SKU, Title, Variant | Stable product ID, optional display title and required edition or variant. Trimmed SKU and variant are case-sensitive. Use strings for IDs with leading zeroes. |
| Supplier, Role | One row per supplier and SKU, with exactly one `current` row and alternatives marked `offer`. Supplier names differing only in case count as duplicates. |
| Currency, Pack, Price, Freight | AUD, EUR, GBP or USD. Enter units per pack, price per pack and freight for the entire product line. Use decimal amounts without symbols, on the same tax basis. Enter zero only for a known zero cost. |
| Stock, Observed, Expires | Stock in units. Use `YYYY-MM-DD` UTC dates. Both the age limit and expiry day are inclusive. |

The quantity applies to every SKU. The desk rounds up to whole packs and checks stock for all units supplied. Allocate any shared freight before import. Future, expired and stale quotes are excluded. An invalid baseline, ambiguous product or lack of a comparable alternative puts that product on hold. Other valid alternatives can still compete if one offer fails. Ties retain the current supplier. Equal alternative costs follow file order.

### Export a decision

- **Review CSV** includes every quote and the reason for each exclusion, even when the list is filtered. Savings appear once per recommended product. Spreadsheet-sensitive text receives a protective apostrophe.
- **Summary JSON** contains settings, counts and currency totals in integer minor units. A pin adds the previous summary and the common-product comparison. Product and supplier names stay out of this report.
- **Shortlist** marks a switch for review. Changing the buying rules clears the shortlist. **Prepare order** groups picks by supplier and currency. Enter a source and a distinct order number for each group. Downloads use revision 1 and the SKU as the line key, with blank case and invoice details. Large groups split at 500 lines or 96 KiB. Use the same source and order number for all parts of one group.

Preview these files in **Outcomes → Import CSV** in the [private workspace](#purchase-outcomes). Use the sample workspace for synthetic data. Confirm order details before committing an estimate. No supplier is contacted. Local files, shortlist and pins stay in the tab until you clear or leave it. Save any downloads you need first.

### Compare from the command line

```bash
npm run --silent suppliers -- --as-of 2026-06-15 --quantity 10 --max-age 14 \
  --json docs/assets/supplier-offers.csv
```

Run from the project root with dependencies installed. Add `--mapping columns.json` for a saved map. The default review date is today in UTC. Quantity is 1–10,000 and maximum age is 0–365 days. Omit `--json` for a text summary. The command exits with 0 for clear, 1 for any held product or excluded quote, and 2 for an input error. The example deliberately exits with 1.

## Purchase outcomes

Open [Field Notes](https://sebby1770.github.io/automated-data-scraper-bot/quotes.html?event=E001&qty=10) and change the quantity. At £24.50 each plus £15 delivery, one copy costs £7.50 more than the current supplier's £32 delivered price. Two copies break even. Ten save £60. Apply the £5 fee to see the invoice saving fall to £55. Select a point on the chart or edit pack sizes to see where that decision changes. The public demo uses synthetic offers and can print or export the comparison locally.

To record purchases, start the [private workspace](#private-workspace). In **Reviews**, load the 15 sample cases. Under **Outcomes**, preview three sample orders and apply them. One invoice verifies £55 against the sample baseline, another £8 is pending and a different edition is held for review. Sample data stays separate from the live profile.

### Record a purchase

Operators and administrators can use **Add order line** or download the template under **Import CSV**. Preview the impact before applying. Each file can contain up to 500 lines and 96 KiB. This example uses the required columns.

```csv
Source,Order,Line,Revision,CaseID,Title,Product,Quantity,Currency,BaselineUnit,BaselinePack,BaselineFreight,OfferUnit,OfferPack,OfferFreight,Invoice,InvoiceTotal,Cancelled
Demo,PO-100,1,1,,Field Notes,BOOK-01,10,GBP,32.00,1,0,24.50,1,15.00,INV-100,265.00,No
```

- Enter the price **per pack** in each Unit column. The calculator rounds each supplier's pack count up and adds freight once per line. Allocate shared charges across lines before import. Enter 0 for free freight and leave unknown costs blank.
- Use the same product and currency for comparable quotes. Optional columns `OfferProduct` and `OfferCurrency` default to the baseline. `BaselineAvailable` and `OfferAvailable` default to Yes. Enter No for unavailable stock. Missing costs, mismatches and unavailable stock keep the line out of savings.
- Use an existing CaseID from the same inbox or leave it blank. Source, Order and Line identify a purchase within that workspace and profile. New lines start at revision 1. Repeat imports of identical evidence have no effect. If another operator changes the ledger after preview, preview again.
- Leave both invoice fields blank for an estimate. To correct the example, submit revision 2 with InvoiceTotal 270.00. The saving becomes £50. Revision 3 with Cancelled set to Yes reverses the remaining £50 and closes the line. Known quote terms and the case link stay fixed.

If freight evidence arrives late, use **Complete costs**. Save it in a separate revision from any invoice change. The history retains the original incomplete quote.

**Verified** means the baseline delivered cost minus the invoice total supplied by the operator. The desk does not independently authenticate invoices. Each currency (AUD, EUR, GBP or USD) has its own totals. Weekly reconciliation shows the change by revision save time, Monday through Sunday UTC. Open a movement to see its order and earlier revisions. Exported files and [backups](strategy/RECOVERY.md) may contain private purchase data.

## What It Does

- Opens a dashboard for sources, rules, notifier readiness, config validation, and manual scrape runs.
- Parses natural-language rule phrases into YAML (`alert when price is below 50`).
- Tracks price history and flags anomalies when values deviate sharply from recent averages.
- Shows sparkline charts and trend indicators in alert output.
- Batches alerts into digest summaries when `digestMode` is enabled.
- Tests rules against pasted JSON/HTML samples in the Rule Sandbox.
- Scrapes HTML pages with CSS selectors for retail or marketplace-style listings.
- Reads RSS feeds for housing/news-style sources.
- Pulls stock quote snapshots from Stooq's public CSV endpoint.
- Fetches JSON REST APIs with dot-notation field mappings.
- Evaluates `all` and `any` rule conditions.
- Deduplicates alerts so the same rule/item pair is not sent repeatedly.
- Sends alerts to console, Discord webhooks, Telegram bots, Slack incoming webhooks, or a generic JSON webhook.
- Compares current values to price history with `changed_by`, `changed_pct`, `increased`, and `decreased` rule operators.
- Matches ranges and prefixes with `between`, `starts_with`, and `ends_with`.
- Tags alerts with `info` / `warning` / `critical` severity and optional `cooldownMinutes`.
- Exports matched alerts to CSV.
- Suppresses live notifier sends during configurable quiet hours while still recording alerts.
- Exposes Prometheus metrics for scrape runs, alerts, sources, and last-run duration.
- Retries HTTP requests with exponential backoff.
- Stores review and delivery records in SQLite. Upstash Redis is optional for deduplication.
- Exposes MCP tools for programmatic control from AI assistants.

## Quick Start

```bash
npm ci
npm run dev
```

Then open:

`http://localhost:5173`

Run the bot without the dashboard:

```bash
npm run scrape:once -- --dry-run --export-csv alerts.csv
```

Create your own editable config:

```bash
npx tsx src/index.ts init
```

Then edit `config.yml`.

## Private workspace

Run `npm run dev` and open [the local workspace](http://127.0.0.1:5173/). Development defaults to an administrator on loopback if credentials are unset. Start with **Example config** and **Load 15 sample cases**. The sample inbox is isolated from live cases and sends nothing. Reloading a protected dashboard requires signing in again.

| Area | What to do |
| --- | --- |
| Reviews | Open a case, inspect the prior value, item, rule, timestamp and delivery status. Assign an owner, snooze for 24 hours, mark useful or dismiss with a reason. Refresh on a conflict. |
| Outcomes | Record purchases, reconcile invoices, inspect weekly changes and export order lines. See [purchase outcomes](#purchase-outcomes). |
| Policies | Enter a change reason, choose “Retail item below budget” and save a £25 draft. Expand the sample replay, review lost and gained cases, then publish or revert. Each revision replaces a single setting on the base file. A file change invalidates older drafts. |
| Watch controls | Validate a profile and inspect the rule sandbox. Dry runs fetch approved data and show up to ten parsed rows per source. Live runs can notify configured destinations. Start the scheduler separately. |
| Operations | Inspect freshness, skipped triggers, run history, feedback and delivery attempts. Pause new live runs or resume after a repair. An in-flight request may finish after a pause. |
| Export JSON | Download the selected workspace and profile's cases, revisions and recent activity. Runs, receipts, attempts, skips and audit history show up to 200 each. Protect the export as private data. |

Under **Policies**, validate a YAML export from the public watch desk. Only approved sources and mappings qualify for a network simulation. An administrator can transfer the travel book price ceiling to the matching example rule. The schedule, templates and destinations stay under server control. Other imports are previews. To repair a price selector, supply two redacted fragments with different expected values. Only a single class that passes both examples is eligible. Optional local ranking sends a list of passing classes to Ollama on loopback. Every change requires explicit publication.

### Access and storage

Copy `.env.example` to a private `.env` file. Set `DASHBOARD_SECRET` for a global administrator or supply `DASHBOARD_USERS` as a JSON array with one unique random token per person. Replace every placeholder below with a separate secret. Keep a global token unset when you only need scoped roles.

```dotenv
DASHBOARD_USERS='[{"name":"Buyer","workspace":"books","role":"operator","profiles":["config.example.yml"],"token":"REPLACE_WITH_RANDOM_TOKEN"}]'
WATCH_WORKSPACE=books
```

Viewers can inspect and export their workspace. Operators can review cases, run approved profiles and retry failures. Scoped admins can pause schedules, reconcile unknown deliveries and publish changes. Process metrics and provider test sends require the global administrator. Profiles refer to files on the server. Give separate teams separate credential references and profiles if their destinations differ. Restrict CLI and MCP access to trusted operators on the host.

All dashboard API routes except `/api/health` require a token in production. Send it as a bearer token or in `x-dashboard-secret`. Set the scheduler's `WATCH_WORKSPACE` and `CONFIG_PATH` to match the UI. Run a single installation with a persistent private `data/` directory. Keep the state, history and both SQLite files together. Old unscoped history belongs to the default workspace and `config.yml`. Other profiles use isolated files. The [recovery guide](strategy/RECOVERY.md) covers snapshot verification, restoration and retention.

### Source quality and delivery

A source with no usable items is held by default. Configure stricter checks under `settings`. A currency check needs an explicit currency field. A freshness check needs a source timestamp. Only set those checks when the feed provides the corresponding evidence.

```yaml
settings:
  sourceContracts:
    retail-demo-books:
      minItems: 1
      requiredFields: [title, price]
```

A held feed adds no observations or price alerts. Healthy sources can continue. The dashboard shows the last good fetch and marks sources stale after twice the configured interval. If an approved provider refuses access, pause the watch and resolve access with its owner.

Live runs use leases and scoped trigger IDs. Give API retries the same `requestId`. A delivery receipt records provider acceptance separately from human review. Inspect **Operations** for any failed or unknown attempts. Retry failures after fixing the destination. For an unknown result, check the provider's records before confirming the outcome. An acknowledged destination is skipped on retry. Deduplication cannot guarantee exactly-once receipt across external systems.

## Natural Language Rules

Type phrases like:

```text
alert when price is below 50
notify if title contains apartment
warn when summary exists
```

The dashboard parser extracts `field`, `operator`, and `value`, then generates YAML you can paste into `config.yml`.

## Digest Mode

Batch alerts into one summary per notifier instead of sending immediately:

```yaml
settings:
  digestMode: true
```

Use the dashboard **Digest preview** button after a run to see the formatted summary.

## Price History & Anomalies

```yaml
settings:
  priceHistoryFields: ["price"]
  anomalyThresholdPercent: 20
```

Each run records numeric snapshots (last 30 points per item). Alerts include sparklines and anomaly badges when a tracked field deviates sharply from its recent average.

## Rule Sandbox

Open **Rule sandbox** in the dashboard, paste sample JSON or HTML, choose a configured rule, and inspect:

- extracted field values
- per-condition pass/fail results
- overall match verdict

## MCP Server

Run the stdio MCP server:

```bash
npm run mcp
```

Exposed tools:

| Tool | Description |
|------|-------------|
| `run_scrape` | Execute one scrape pass (`dryRun` optional) |
| `list_sources` | List configured sources |
| `list_rules` | List configured alert rules |
| `get_health` | Return version and uptime |

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "data-scraper-bot": {
      "command": "npm",
      "args": ["run", "mcp"],
      "cwd": "/absolute/path/to/automated-data-scraper-bot"
    }
  }
}
```

### Cursor

Add an MCP server entry pointing at `npm run mcp` in the project directory. Set `CONFIG_PATH` if you use a custom config file.

## Notifications

Copy `.env.example` to `.env` and fill in whichever notifier you want:

```bash
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
TELEGRAM_BOT_TOKEN=123456:abc...
TELEGRAM_CHAT_ID=123456789
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
WEBHOOK_URL=https://your-service.example.com/alerts
```

Enable the notifier in `config.yml`:

```yaml
notifiers:
  - type: discord
    enabled: true
    webhookUrlEnv: DISCORD_WEBHOOK_URL
  - type: slack
    enabled: true
    webhookUrlEnv: SLACK_WEBHOOK_URL
  - type: webhook
    enabled: true
    webhookUrlEnv: WEBHOOK_URL
```

Use the dashboard **Test** button next to each notifier to verify delivery.

## Quiet Hours

Suppress live notifier sends overnight while still recording alerts in run output:

```yaml
settings:
  quietHours:
    start: "23:00"
    end: "07:00"
    timezone: "local"
```

## Config Profiles

Set a default profile with `CONFIG_PATH` or switch profiles from the dashboard dropdown. Example profiles live in `configs/`:

- `configs/stocks-watch.yml` — stock quote and price-change rules
- `configs/retail-watch.yml` — retail demo with budget and increase rules

## Comparison Rules

Compare current numeric fields against the previous price-history snapshot:

```yaml
rules:
  - name: "TSLA price drop"
    source: tsla-stock
    all:
      - field: price
        operator: decreased
    message: "{{symbol}} dropped to {{price}} since the last check."

  - name: "Retail sharp move"
    source: retail-demo-books
    all:
      - field: price
        operator: changed_pct
        value: 10
    message: "{{title}} moved more than 10%: {{price}}"
```

Supported operators:

`<`, `<=`, `>`, `>=`, `==`, `!=`, `contains`, `not_contains`, `regex`, `exists`, `changed_by`, `changed_pct`, `increased`, `decreased`

## JSON Source Example

```yaml
sources:
  - id: json-api-demo
    type: json
    label: "JSON API demo"
    url: "https://jsonplaceholder.typicode.com/posts"
    itemsPath: ""
    idFields: ["id"]
    fields:
      title: "title"
      summary: "body"
```

## Rule Example

```yaml
rules:
  - name: "Retail item below budget"
    source: retail-demo-books
    all:
      - field: price
        operator: "<="
        value: 35
    message: "{{title}} is {{price}}: {{url}}"
```

## Docker

Create a private `.env` as described above, then run `docker compose up --build`. Open [the dashboard](http://127.0.0.1:5173/). The image runs as a non-root user. The named volume holds state. Mount your own profile read-only if needed. A local production build uses `npm run build` and `npm run app:start`. The browser smoke test runs with `npm run smoke:browser` after building. Set `CHROME_PATH` when Chrome is outside the standard location.

## Vercel Cron

The repository includes an optional API adapter and a five-minute cron definition. Set a separate `CRON_SECRET` and dashboard credentials. The shared inbox requires the persistent Node service. A transient filesystem cannot safely coordinate live runs. Vercel live runs require persistent absolute paths for `OPERATIONS_FILE`, `PRICE_HISTORY_FILE` and `STATE_FILE` outside temporary storage. Without these, use dry runs. An Upstash dedupe store alone does not provide the operations ledger.

## Local Scheduler

```bash
npm run scrape:watch
```

The interval is controlled by:

```yaml
settings:
  runIntervalSeconds: 300
```

## Responsible Scraping

Check each target site's terms and robots.txt. Prefer official APIs, feeds, or export endpoints when they exist. Keep intervals reasonable and identify your bot with a clear user agent. HTTP requests automatically retry with backoff on transient failures.

## Health Check

```bash
curl http://localhost:5173/api/health
```

Example response:

```json
{
  "ok": true,
  "data": {
    "version": "0.6.0",
    "uptime": 12.34
  }
}
```

## Config Validation

```bash
curl -H "Authorization: Bearer $DASHBOARD_SECRET" http://localhost:5173/api/config/validate
```

Returns warnings (missing env vars, empty rules) and errors (invalid references, schema issues).

## Prometheus Metrics

The process counts records excluded by live quality checks in `quality_rows_held_total`. The counter `quality_holds_total{reason="drop"}` counts sources held for volume loss. Other reasons include `volume`, `duplicate`, `currency`, `required`, `freshness` and `range`. Each reason counts once per source per run. A source may fail several checks. These counters omit source IDs and field names and reset on process restart.

```bash
curl -H "Authorization: Bearer $DASHBOARD_SECRET" http://localhost:5173/api/metrics
```

Example output:

```text
# HELP scrape_runs_total Total number of scrape runs completed
# TYPE scrape_runs_total counter
scrape_runs_total 3
# HELP alerts_total Total alerts generated across all runs
# TYPE alerts_total counter
alerts_total 5
# HELP sources_count Number of configured sources in the last run
# TYPE sources_count gauge
sources_count 4
# HELP last_run_duration_ms Duration of the most recent scrape run in milliseconds
# TYPE last_run_duration_ms gauge
last_run_duration_ms 1240
```

## Scripts

```bash
npm run dev
npm run mcp
npm run app:build
npm run app:start
npm run scrape:once
npm run scrape:watch
npm run typecheck
npm run lint
npm test
npm run build
```

## Project Layout

```text
src/web/                React dashboard
src/server.ts           Local dashboard/API server
src/mcp-server.ts       MCP stdio tool server
src/nl-rules.ts         Natural language rule parser
src/digest.ts           Digest batching and formatting
src/sandbox.ts          Rule sandbox evaluator
src/anomaly.ts          Anomaly detection helpers
src/state/price-history.ts  Numeric field history store
api/cron/scrape.ts      Vercel Cron endpoint
api/[...path].ts        Serverless adapter
src/http-api.ts         Authenticated dashboard routes
src/review-store.ts     Review decisions, audit and policy revisions
src/state/operations.ts Run leases, outbox and receipts
src/replay.ts           Fixed-clock catalogue evaluation
configs/                Example config profiles for dashboard switching
src/state/              File, memory, and Upstash Redis state
config.example.yml      Example watchlist and rules
Dockerfile              Multi-stage production image
docker-compose.yml      Local container orchestration
```
