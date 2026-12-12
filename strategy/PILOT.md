# Buyer pilot scorecard

Use the offline scorecard to decide whether a buyer and sponsor should review an expansion. It never fetches offers, sends alerts or changes a live policy.

## Freeze the evaluation

1. The buyer defines eligibility and what counts as a critical miss. Separate calibration and evaluation by time and supplier. Freeze the two GBP ceilings, rubric and test period before scoring.
2. Run in shadow for two weeks. Have reviewers label every offer, including suppressed ones, without showing the rule outcome. Adjudicate disagreements. Store the labelled CSV and measurements privately.
3. The operator records paired review time on matched batches, provider receipts, due runs, injected faults, security sign-off, a [recovery rehearsal](RECOVERY.md) and operating costs. Save the Git revision, input files and JSON report together. The report includes SHA-256 hashes of both inputs.

### Holdout CSV

Use one unique event per offer. Include stable supplier and product IDs so repeated products remain visible. Prices are nonnegative GBP amounts with up to two decimal places. The four binary columns require `Yes` or `No`. A critical offer must also be actionable.

```csv
Book,Price,Currency,Event,PriorGBP,AlternativeGBP,InStock,EditionMatch,Actionable,ReviewReason,Critical,SupplierID,ProductID
Field Notes,24.50,GBP,A001,42.00,32.00,Yes,Yes,Yes,Comparable and available,Yes,S01,P01
City Atlas,18.75,GBP,A002,28.17,28.00,Yes,No,No,Wrong edition,No,S02,P02
```

### Measures JSON

All fields below are required. Use pseudonymous reviewer IDs and one timing pair per matched batch, with equal incoming offer counts in each arm. Include time spent auditing suppressions. Costs and the approved cap use AUD for the same reporting period. These example measurements are illustrative.

```json
{
  "reviewTimings": [
    {"reviewer":"R1","offers":100,"baselineMinutes":30,"candidateMinutes":20},
    {"reviewer":"R2","offers":50,"baselineMinutes":14,"candidateMinutes":9}
  ],
  "intendedDeliveries": 500,
  "acceptedWithinFiveMinutes": 495,
  "deliveryTimeouts": 3,
  "dueRuns": 1000,
  "freshRuns": 994,
  "injectedFaults": 8,
  "undetectedFaults": 0,
  "costAUD": 800,
  "spendCapAUD": 1000,
  "securityPassed": true,
  "recoveryPassed": true
}
```

Count each intended, unsuppressed destination once. Late or unresolved sends count against acceptance. Timeouts are unresolved destinations and must exclude timely acceptances. A fresh run produced validated data within twice its scheduled interval. Record planned pauses separately and agree exclusions before the pilot. Inject at least one drift fault.

## Run from the repository root

```sh
npm ci
npm run replay -- --summary
npm run pilot --silent
npm run pilot --silent -- --input ../holdout.csv --measures ../measures.json --baseline 35 --ceiling 25 > ../pilot-report.json
```

The bundled 100-offer demo has 12 eligible offers. Its 12/12 recall has a 95% Wilson lower bound near 76%. Both the demo and the two-row example above have insufficient evidence for expansion.

## Act on the report

- **Pause** on any critical miss or when spending reaches the cap. The CLI writes the report and exits with status 2. At 80% it sets `spendAlert`. Use a scheduler or provider controls to stop optional workloads and notify the owner. The scorer has no access to cloud billing or running jobs.
- **Hold** unless median active minutes per 100 incoming offers fall at least 30%, observed recall reaches 95% across at least 100 eligible cases, and precision improves by at least 10 percentage points against the same cohort.
- **Check operations** for at least 99% timely acceptance over 500 or more intended deliveries, 99% fresh runs, zero undetected injected faults and both sign-offs.
- **Request sponsor review** only when `decision` equals `Ready for sponsor review`. Invalid inputs exit 1. Other completed reports exit 0, including holds and insufficient evidence. Check the decision before any rollout. The sponsor still needs to confirm capacity gains and assign an owner.

Inspect missed event IDs, group counts and reviewer spread. Wilson intervals describe individual events and can understate uncertainty when products or suppliers repeat. The scorer assumes a fully labelled holdout and cannot verify label quality, independence, true provenance or the absence of calibration overlap. Weighted sampling requires a separate analysis.
