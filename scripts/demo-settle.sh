#!/usr/bin/env bash
set -u
BASE="${BASE_URL:?set BASE_URL}"
EMAIL="${DEMO_EMAIL:?set DEMO_EMAIL}"
PASS="${DEMO_PASSWORD:?set DEMO_PASSWORD}"
TOKEN=$(curl -s -X POST "$BASE/auth/signin" -H "content-type: application/json" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASS\"}" \
  | sed -E 's/.*"accessToken":"([^"]+)".*/\1/')
AUTH="authorization: Bearer $TOKEN"
settle() { curl -s -X POST "$BASE/sandbox/transfers/$1/settle" -H "content-type: application/json" -H "$AUTH" -d "$2"; echo; }

echo "== 1. Transfers created by the split (all PENDING)"
curl -s "$BASE/transfers" -H "$AUTH" | cut -c1-700; echo
REFS=$(curl -s "$BASE/transfers" -H "$AUTH" | grep -o 'ps_[a-f0-9]*')
REF1=$(echo "$REFS" | sed -n 1p)
REF2=$(echo "$REFS" | sed -n 2p)
read -r -p "[Enter to settle one as SUCCESS] "

echo "== 2. Settle as success (signed webhook event)"
settle "$REF1" '{"outcome":"success"}'
read -r -p "[Enter to settle another as FAILED] "

echo "== 3. Settle as failed (ledger reversal)"
settle "$REF2" '{"outcome":"failed","reason":"sandbox test"}'
read -r -p "[Enter to show the results] "

echo "== 4. Transfers now"
curl -s "$BASE/transfers" -H "$AUTH" | cut -c1-800; echo
echo "== 5. Ledger history (look for TRANSFER_REVERSAL)"
curl -s "$BASE/transactions" -H "$AUTH" | cut -c1-600; echo
echo "== 6. Wallets (refunded balance)"
curl -s "$BASE/wallets" -H "$AUTH"; echo
