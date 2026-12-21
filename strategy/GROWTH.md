# Buying desk growth plan

**Decision for the next six months** · Start with one buying team that regularly compares supplier catalogues. Give them a way to prove what happened after an alert, then test whether a second team can adopt the same workflow without a custom build.

[One-page brief](Growth-brief.pdf) · [Live buying demo](https://sebby1770.github.io/automated-data-scraper-bot/replay.html) · [Delivery backlog](Growth-backlog.csv) · [Pilot scorecard](PILOT.md) · [Recovery drill](RECOVERY.md)

This proposal builds on [release e149ca1](https://github.com/Sebby1770/automated-data-scraper-bot/commit/e149ca18d11e22c35ed6c5ed639b8795c1599eb3) and the [original executive plan](Executive-plan.pdf). It assumes two engineers, a part-time designer, a buyer and a finance reviewer. The dates are planning estimates. The customer targets below still need validation. With one engineer, keep the order of work and extend the timeline.

## Supplier comparison milestone

The [Supplier desk](https://sebby1770.github.io/automated-data-scraper-bot/suppliers.html) now supports column mapping, exact SKU and variant checks, stock and date checks, plus a shortlist that feeds the existing order importer. The [walkthrough](../README.md#supplier-desk) uses synthetic data. Next, run a consented supplier export through the mapping with a buyer. Have a finance reviewer reconcile a shortlist against the actual order, including shared freight and any fees. Record unexpected exclusions and incorrect matches before expanding the pilot.

## Implementation update · 14 December 2026

The [quote comparison](https://sebby1770.github.io/automated-data-scraper-bot/quotes.html) now covers all 100 sample offers. The [private desk](../README.md#purchase-outcomes) records order lines, compares quotes with invoices and reports weekly corrections and cancellations by currency. The next step is to reconcile a consented order file with a buyer and finance reviewer. The synthetic examples establish how the calculation works. Commercial impact still needs pilot evidence.

## 1. The product to build

A buyer opens the desk on Monday and sees **which supplier offers are worth acting on before they expire**. For each one, the desk shows the comparable quote, quantity, delivery cost, data age and reason for the recommendation. On Friday, the buyer can show finance which purchases changed, how much they cost and which opportunities the rules missed.

The [100-offer replay](../docs/assets/pricing-replay.csv) already shows the trade-off. A £25 ceiling reduces reviews from 40 to 15 while retaining 12 of 12 labelled opportunities. A £20 ceiling [misses three](https://sebby1770.github.io/automated-data-scraper-bot/replay.html?limit=20&base=35&view=missed#E001). Those are synthetic outcomes. A smaller queue alone tells us little about purchasing value.

### The next demo, in 90 seconds

1. **Find the exception.** Show two offers for Field Notes. Flag an apparently cheaper copy with the wrong edition and explain why it cannot enter the comparison.
2. **Show the maths.** Assume the buyer needs ten copies. The approved alternative costs £32 each with delivery included, or £320. The new offer is £24.50 each plus £15 freight, or £260. The potential saving is **£60**. At two copies with the same freight, the saving falls to **£0**. Let the audience change the quantity.
3. **Prove the outcome.** Link an order, then an invoice with an extra £5 fee. Show **£55 verified** beside the £60 estimate and explain the difference. Re-import the invoice and show that the total stays £55.
4. **Expose uncertainty.** Mark the comparable quote as invalid. Move the case to “Needs evidence” and exclude it from the verified total until the evidence is restored. Keep the original audit trail.

Only the book prices come from the fixture. Quantities, freight, fees and the purchase are illustrative. Use synthetic records on the public site and keep supplier files and invoices in the private installation.

## 2. Where to invest

| Priority | Evidence in today's code | Change | Test of success |
| --- | --- | --- | --- |
| 1 · Value | [The queue](../src/web/Workspace.tsx) can sort by percentage drop. [Review decisions](../src/review-store.ts) record usefulness, ownership and dismissal. | Add comparable quotes, quantities, order lines and invoice adjustments. Keep review status separate from purchase status. | Every pound in the verified total opens the evidence behind it. Repeated imports never add value twice. |
| 2 · Supply | [Price-rule transfer](../src/policy-preview.ts) recognises one travel-book listing. [Import validation](../src/config-import.ts) already limits permitted sources. | Build a private mapping wizard for approved supplier files. Preview ten rows, save a versioned mapping and quarantine ambiguous products. | Three distinct supplier formats onboard in under 30 minutes each without a code change. Zero automatic merges of known conflicting variants in the test set. |
| 3 · Trust | [Live cases](../src/review-store.ts) come from alerts. The [pilot scorer](../src/pilot.ts) requires a separately labelled holdout. | Retain a bounded, private evaluation sample before filtering. Include suppressed offers. Add blind review, adjudication and a repeatable weekly report. | Every incoming row in a frozen batch is accounted for. The same inputs and policy produce the same results. |
| 4 · Scale | [Case listing](../src/review-store.ts) loads the whole queue. [Operations history](../src/state/operations.ts) and reviews are in separate stores. | Page results on the server, recover cases after interrupted writes and measure end-to-end load. | A crash between run completion and case recording can be repaired without duplicating cases or resending accepted messages. |

## 3. What the team ships

| Window | Product and engineering | Customer work | Decision at the end |
| --- | --- | --- | --- |
| Days 1–10 | Build the quantity comparison and invoice reconciliation using fixed examples. Add checks for duplicates, wrong editions, cancellations and missing freight. | Observe five buyers doing a recent comparison. Ask one team for a redacted, approved sample and agree on the baseline quote with finance. | Continue if at least three buyers describe a recurring decision and one team can supply comparable evidence. Otherwise revise the use case before adding infrastructure. |
| Weeks 3–6 | Release the supplier wizard, identity checks, case history and evidence export privately. Add server-side filters and stable pagination. | Onboard two suppliers for one category. Test the workflow with five reviewers. | Four of five reviewers independently explain a comparison and record a decision within two minutes. Investigate every wrong match. |
| Weeks 7–12 | Freeze a holdout, capture exclusions, add the weekly report and rehearse recovery. Run in shadow for at least two weeks without external notifications. | Review every offer in the holdout blind. Reconcile quotes and invoices weekly. After sign-off, enable one monitored test destination. | Apply the [existing pilot gates](PILOT.md). Extend measurement if the cohort is too small. Stop on a critical miss or spend cap. |
| Months 4–6 | Package approved mappings as reusable templates. Add a read-only order import and scheduled private reports. Introduce a second team only after isolation tests pass. | Recruit two further teams in the same category. Offer a fixed-scope pilot, agree its success criteria up front and ask for a paid continuation decision. | Expand one category only if at least two teams use the report in four consecutive weekly reviews and one commits to continuing at an agreed price. |

**Resourcing rule.** Engineer A owns the buyer experience and comparisons. Engineer B owns data integrity, recovery and reporting. Keep one deliverable per engineer in progress. Defer the next integration if the prior milestone fails its checks. The [backlog](Growth-backlog.csv) lists dependencies and completion tests.

## 4. The first ten working days

| Days | Deliverable | Completion test |
| --- | --- | --- |
| 1–2 | Buyer interview guide, a worked comparison and a signed definition of a valid alternative | Buyer and finance can independently reproduce the baseline and agree when to withhold a result. |
| 3–4 | Pure calculation module with integer minor units, unit and pack conversions, delivery and fees | Ten-copy, two-copy, extra-fee, negative-difference, zero-quantity and incompatible-currency tests pass. |
| 5–6 | Evidence panel with comparison breakdown, quantity control and accessible mobile layout | A buyer can explain a changed result with keyboard only. No horizontal overflow at 320 px. |
| 7–8 | Private order-line import, duplicate detection and corrections | Replaying the same file changes nothing. A corrected invoice creates a traceable adjustment. A cancelled line reverses the original amount. |
| 9–10 | Weekly report prototype and an observed demo | Every reported number drills down to an eligible order line. Publish the test results and the reasons buyers hesitated. |

### How to record value

- Freeze a time-valid comparison before the decision. Match product, edition, pack size, quantity, currency, tax basis, availability and delivery window. Missing costs stay unknown. Use the same quantity on both sides.
- Calculate **potential saving** as the comparable delivered total less the proposed delivered total. Calculate **verified saving** from the same baseline less the reconciled invoice total, including fees, credits and returns. Show losses as negative values. Never add potential and verified amounts together.
- Deduplicate on workspace, source system, order and line ID. Track invoice revisions and reversals as distinct events. Attribute each line once, even if several alerts pointed to it. Keep currencies separate until an approved exchange-rate policy exists.
- Report verified savings beside the share of eligible purchased lines with evidence. Target at least 90% coverage and 100% traceability for included lines. Report unmatched, pending and excluded amounts separately. Finance must agree that the alternative was genuinely available.
- Report time saved independently. Track staff effort, support and hosting costs in the same period. Avoid converting productivity gains into cash savings without finance approval.

## 5. A front end worth showing

**Today** opens on decisions due soon. Each row shows product, supplier, time left, quantity, expected benefit and data freshness. Expired or stale offers cannot lead the ranking. Give “Needs evidence” its own queue, with a specific explanation for each hold.

**Compare** keeps two quotes aligned line by line. Highlight the one field that changes the decision, such as freight, minimum order or edition. Keep the original price, normalised unit price and total delivered cost visible together. On mobile, stack the quotes and keep the total in view.

**Outcomes** shows a weekly movement from estimated to invoiced amounts. Every change opens its source record. Pair the chart with a keyboard-accessible table, clear empty states and a private export. Recheck 320 px, 200% zoom, keyboard navigation and a screen reader with real reviewers.

**Public demo** leads with the quantity example and a link to the existing threshold replay. Offer a downloadable synthetic supplier template. Let visitors try the example without uploading data. Keep any private trial request separate and opt-in.

## 6. How to grow without overbuilding

1. **Start with repeat buyers.** Seek teams comparing at least two approved catalogues each week. During discovery, ask them to reconstruct the last purchase they changed and the evidence that convinced them. Record objections and reasons for declining.
2. **Test activation.** Define an activated team as one that imports two catalogues, resolves one match and records a first decision. Measure elapsed time, abandoned steps and help requests. Target one working session. Collect only agreed, minimal usage counts.
3. **Test retention.** Count teams that open a report and record a decision in each of four consecutive weeks. Compare with all activated teams old enough to qualify. Keep raw counts visible for small cohorts.
4. **Test willingness to pay.** Offer one category, a limited number of approved feeds and a weekly reconciliation. Quote a fixed pilot fee only after measuring support time and storage. Track paid commitments, reasons for declining and contribution after operating and support costs.
5. **Choose the next market from evidence.** Consider another repeat-purchase category only when identifiers, units and invoices transfer cleanly. Keep news, housing and stock monitoring available. Give them separate success measures before investing in dedicated workflows.

## 7. Engineering and launch safeguards

- **Data integrity first.** Persist a recoverable link between completed runs and review cases. Inject a crash at the boundary, restart and compare case IDs and destination receipts. Give every failed import a reason and a safe replay path.
- **Measure before migrating.** Test 10,000, 100,000 and 1 million synthetic offers with concurrent review sessions. Record p95 time to first queue page, memory, import time, schedule lag and recovery time on a documented machine. Target under two seconds for the first page with ten reviewers at the intended pilot size. The existing in-memory rule benchmark measures a smaller part of the system.
- **Keep hosting proportional.** Begin with the persistent Node installation. Evaluate managed PostgreSQL and a durable worker queue if measured contention persists after indexing and pagination or multiple hosts become necessary. For an AWS Melbourne pilot, document a monthly cap, confirm available services and test rollback before provisioning. No cloud spend is assumed.
- **Protect each team.** Exercise cross-workspace access, exports, retries, deletion and restore. Keep supplier and order data out of public fixtures and logs. Agree retention with the buyer, minimise stored fields and test expiry against [backup and recovery procedures](RECOVERY.md). Use approved feeds and respect source limits.
- **Keep automation reviewable.** Use deterministic matching first. Measure proposed mapping changes against labelled examples. A person approves ambiguous matches and policy changes. Leave automatic purchasing, broad web crawling and self-publishing model changes outside this plan.

## 8. The weekly decision

| Question | Evidence | Action |
| --- | --- | --- |
| Are buyers doing less work safely? | At least 30% less median review time per 100 offers, at least 95% recall over 100 or more eligible cases, precision up at least 10 percentage points and zero critical misses. | Investigate misses before widening scope. A critical miss pauses expansion. |
| Is the service dependable? | At least 99% of 500 or more intended deliveries accepted within five minutes, 99% fresh runs, zero undetected injected faults and security and recovery sign-off. | Keep shadow mode or limit the rollout until the gates pass. |
| Is the value defensible? | Verified savings by currency, evidence coverage, disputed or reversed lines, support effort and actual spend against the approved cap. | Warn at 80% of the cap. Stop at the cap. Assign an operator to act on the scorecard exit status. |
| Is there repeat demand? | Activation time, four-week usage, paid continuation decisions and reasons for churn. | Keep the scope narrow if usage requires repeated intervention or there is no buyer commitment. |

The sponsor decides whether to expand, repeat a narrower pilot or stop. A successful demo earns a pilot discussion. Real purchase evidence and repeat usage determine what comes next.
