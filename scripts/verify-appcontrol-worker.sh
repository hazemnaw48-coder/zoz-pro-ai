#!/usr/bin/env bash
# Proves the app's control plane reaches the standalone Worker + D1 and not the Supabase function.
#
# It reads the host and path straight out of the Kotlin constant the app ships, so a mismatch
# between this script and the build is impossible. Every probe is non-mutating: an unknown pairing
# code and an unknown device token are rejected by the Worker, no device is created, nothing is
# ingested, and the kill switch is never touched.
#
# Usage: scripts/verify-appcontrol-worker.sh
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/android/app/src/main/java/com/zozpro/flowbridge/net/EngineEndpoints.kt"
HOST="$(sed -n 's/.*CONTROL_HOST = "\([^"]*\)".*/\1/p' "$SRC" | head -n1)"
PATH_PART="$(sed -n 's/.*CONTROL_PATH = "\([^"]*\)".*/\1/p' "$SRC" | head -n1)"
BASE="https://$HOST"
API="$BASE$PATH_PART"

fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }

echo "worker: $BASE"
echo "action api: $API"
echo

case "$HOST" in
  *supabase*) fail "control host points at supabase";;
  *workers.dev) pass "control host is the Cloudflare Worker";;
  *) fail "control host is neither the Worker nor supabase: $HOST";;
esac

status=$(curl -s -o /tmp/ac-health.json -w '%{http_code}' "$BASE/health")
if [ "$status" = "200" ] && grep -q '"ok":true' /tmp/ac-health.json; then
  pass "GET /health -> 200 (Worker and its D1 binding answer)"
else
  fail "GET /health -> $status $(head -c 200 /tmp/ac-health.json)"
fi

# A well-formed but unknown pairing code: the Worker must look it up in D1 and refuse.
status=$(curl -s -o /tmp/ac-pair.json -w '%{http_code}' -X POST "$API" \
  -H 'content-type: application/json' \
  -d '{"action":"pair_exchange","pairing_code":"0123456789abcdef0123456789abcdef","device_name":"probe","app_version":"probe","app_package":"com.zozpro.flowbridge.auto2.sbstest"}')
if [ "$status" = "401" ] && grep -q 'رمز الاقتران' /tmp/ac-pair.json; then
  pass "POST pair_exchange -> 401 from the Worker's own D1 challenge lookup (no device created)"
else
  fail "POST pair_exchange -> $status $(head -c 200 /tmp/ac-pair.json)"
fi

# Malformed code: the Worker's format guard answers before any database work.
status=$(curl -s -o /tmp/ac-pair2.json -w '%{http_code}' -X POST "$API" \
  -H 'content-type: application/json' \
  -d '{"action":"pair_exchange","pairing_code":"short"}')
if [ "$status" = "400" ]; then
  pass "POST pair_exchange with a malformed code -> 400 (Worker validates the contract)"
else
  fail "POST pair_exchange malformed -> $status $(head -c 200 /tmp/ac-pair2.json)"
fi

# Heartbeat with a syntactically valid but unknown device token: rejected against D1 credentials.
TOKEN="$(printf 'a%.0s' $(seq 1 48))"
status=$(curl -s -o /tmp/ac-hb.json -w '%{http_code}' -X POST "$API" \
  -H 'content-type: application/json' -H "x-zoz-device-token: $TOKEN" \
  -d '{"action":"heartbeat","app_version":"probe"}')
if [ "$status" = "401" ] && grep -q 'غير مقرون' /tmp/ac-hb.json; then
  pass "POST heartbeat -> 401 against the Worker's device credentials (no Supabase involved)"
else
  fail "POST heartbeat -> $status $(head -c 200 /tmp/ac-hb.json)"
fi

echo
if [ "$fails" -eq 0 ]; then
  echo "all probes passed"
  exit 0
fi
echo "$fails probe(s) failed"
exit 1
