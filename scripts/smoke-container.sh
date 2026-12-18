#!/usr/bin/env bash
set -euo pipefail

# Use a disposable credential and a loopback-only port allocated by Docker.
DASHBOARD_SECRET=$(openssl rand -hex 32)
export DASHBOARD_SECRET
container=$(docker run -d -p 127.0.0.1::5173 -e DASHBOARD_SECRET scraper-dashboard:test)
cleanup() {
  if [ "$?" -ne 0 ]; then docker logs "$container"; fi
  docker rm -f "$container" >/dev/null
}
trap cleanup EXIT
base="http://$(docker port "$container" 5173/tcp)"
auth="Authorization: Bearer $DASHBOARD_SECRET"
for attempt in {1..20}; do
  if curl -fs --max-time 3 "$base/api/health" | jq -e '.ok' >/dev/null; then break; fi
  if [ "$attempt" = 20 ]; then echo "Dashboard failed to become healthy" >&2; exit 1; fi
  sleep 1
done
test "$(docker exec "$container" id -u)" != 0
docker exec "$container" node --input-type=module -e '
  import { assessQuality } from "./dist/docs/quality.js";
  const report = assessQuality([{ id: "a", data: { price: 10 } }],
    { maxDropPercent: 50, numericRanges: { price: { min: 1 } } }, 2);
  if (report.status !== "hold" || !report.checks.some(c => c.code === "drop" && c.status === "hold")) process.exit(1);
'
docker exec "$container" sh -c 'test -w data && test ! -e .env && test ! -e config.yml'
curl -fsS "$base/" | grep -q 'id="root"'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/api/config")" = 401
curl -fsS -H "$auth" "$base/api/config/profiles" |
  jq -e '.data.profiles | map(.id) | contains(["config.example.yml", "configs/retail-watch.yml", "configs/stocks-watch.yml"])'
curl -fsS -H "$auth" -H 'Content-Type: application/json' -d '{}' \
  "$base/api/review/demo?profile=config.example.yml" | jq -e '.ok'
curl -fsS -H "$auth" "$base/api/review?profile=config.example.yml&mode=demo" | jq -e '.data.cases | length == 15'
curl -fsS -H "$auth" "$base/api/review?profile=config.example.yml" | jq -e '.data.cases | length == 0'

# Exercise the shared calculator in the production image and verify that a
# preview alone leaves the ledger untouched.
orders="$base/api/review/outcomes"
scope='profile=config.example.yml&mode=demo'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$orders?$scope")" = 401
jq -Rs '{csv: ., commit: false}' <<'CSV' |
Source,Order,Line,Revision,CaseID,Title,Product,Quantity,Currency,BaselineUnit,BaselinePack,BaselineFreight,OfferUnit,OfferPack,OfferFreight,Invoice,InvoiceTotal,Cancelled
Demo,PO-100,1,1,,Field Notes,BOOK-01,10,GBP,32.00,1,0,24.50,1,15.00,INV-100,265.00,No
CSV
  curl -fsS -H "$auth" -H 'Content-Type: application/json' --data-binary @- "$orders/import?$scope" |
  jq -e '.data.totals[0].verified == 5500 and .data.changes.inserted == 1'
curl -fsS -H "$auth" "$orders?$scope" | jq -e '.data.lines | length == 0'
