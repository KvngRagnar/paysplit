#!/usr/bin/env bash
set -u
BASE="${BASE_URL:?set BASE_URL}"
EMAIL="${DEMO_EMAIL:?set DEMO_EMAIL}"
PASS="${DEMO_PASSWORD:?set DEMO_PASSWORD}"
RUN="${RUN_ID:?set RUN_ID}"
TOKEN=$(curl -s -X POST "$BASE/auth/signin" -H "content-type: application/json" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASS\"}" \
  | sed -E 's/.*"accessToken":"([^"]+)".*/\1/')
AUTH="authorization: Bearer $TOKEN"

echo "== 1. Re-send the SAME pay-in reference (expect duplicate:true, no second split)"
curl -s -X POST "$BASE/sandbox/pay-in" -H "content-type: application/json" -H "$AUTH" \
  -H "Idempotency-Key: demo-payin-$RUN" \
  -d "{\"amountKobo\":60000000,\"reference\":\"demo-payin-$RUN\"}"; echo
read -r -p "[Enter for the pay-cycle trigger] "

echo "== 2. Trigger the pay cycle again (expect created:false)"
curl -s -X POST "$BASE/pay-cycles/trigger" -H "content-type: application/json" -H "$AUTH" \
  -H "Idempotency-Key: trigger-$RUN" -d '{}'; echo
read -r -p "[Enter for the statement] "

echo "== 3. Statement (opening + credits - debits = closing)"
curl -s "$BASE/statements?from=2026-12-01&to=2026-12-31" -H "$AUTH" | cut -c1-420; echo
read -r -p "[Enter for notifications] "

echo "== 4. Notifications"
curl -s "$BASE/notifications" -H "$AUTH" | cut -c1-700; echo
