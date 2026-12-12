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
docker exec "$container" sh -c 'test -w data && test ! -e .env && test ! -e config.yml'
curl -fsS "$base/" | grep -q 'id="root"'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/api/config")" = 401
curl -fsS -H "$auth" "$base/api/config/profiles" |
  jq -e '.data.profiles | map(.id) | contains(["config.example.yml", "configs/retail-watch.yml", "configs/stocks-watch.yml"])'
curl -fsS -H "$auth" -H 'Content-Type: application/json' -d '{}' \
  "$base/api/review/demo?profile=config.example.yml" | jq -e '.ok'
curl -fsS -H "$auth" "$base/api/review?profile=config.example.yml&mode=demo" | jq -e '.data.cases | length == 15'
curl -fsS -H "$auth" "$base/api/review?profile=config.example.yml" | jq -e '.data.cases | length == 0'
