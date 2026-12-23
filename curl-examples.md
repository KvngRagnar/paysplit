# PaySplit curl examples

Base URL: `https://paysplit-hq1b.onrender.com` (free tier, first request may take up to a minute to wake).
All amounts are integer kobo (NGN 600,000 = 60,000,000 kobo). Replace placeholders in `<angle brackets>`. No real secrets belong in this file.

```bash
BASE=https://paysplit-hq1b.onrender.com
```

## 1. Sign up and sign in

```bash
curl -s -X POST $BASE/auth/signup -H "content-type: application/json" \
  -d '{"email":"you@example.com","password":"<12+ char password>"}'

TOKEN=$(curl -s -X POST $BASE/auth/signin -H "content-type: application/json" \
  -d '{"email":"you@example.com","password":"<password>"}' \
  | sed -E 's/.*"accessToken":"([^"]+)".*/\1/')

curl -s $BASE/me -H "authorization: Bearer $TOKEN"
```

## 2. KYC (Prembly sandbox, sample values)

```bash
curl -s -X POST $BASE/kyc/nin -H "content-type: application/json" \
  -H "authorization: Bearer $TOKEN" -d '{"nin":"12345678901"}'

curl -s -X POST $BASE/kyc/face -H "content-type: application/json" \
  -H "authorization: Bearer $TOKEN" -d '{"image":"<base64 JPEG or PNG>"}'

curl -s $BASE/kyc/status -H "authorization: Bearer $TOKEN"
```

## 3. Beneficiaries (bank resolved through Paystack)

```bash
curl -s -X POST $BASE/beneficiaries -H "content-type: application/json" \
  -H "authorization: Bearer $TOKEN" \
  -d '{"name":"Mother","bankCode":"001","accountNumber":"0000000000"}'
```

## 4. Split rules

```bash
# FIXED: amount in kobo. PERCENTAGE: amount in basis points (1000 = 10%).
curl -s -X POST $BASE/split-rules -H "content-type: application/json" \
  -H "authorization: Bearer $TOKEN" \
  -d '{"destinationType":"BENEFICIARY","beneficiaryId":"<id>","kind":"FIXED","amount":10000000,"priority":1,"active":true}'

curl -s -X POST $BASE/split-rules -H "content-type: application/json" \
  -H "authorization: Bearer $TOKEN" \
  -d '{"destinationType":"SAVINGS","kind":"FIXED","amount":20000000,"priority":3,"active":true}'

curl -s $BASE/split-rules -H "authorization: Bearer $TOKEN"
```

## 5. Collection account and sandbox pay-in (triggers the split)

```bash
curl -s -X POST $BASE/collection-account -H "content-type: application/json" \
  -H "authorization: Bearer $TOKEN" -d '{}'

# Idempotency-Key must equal reference. Re-sending the same reference is a no-op.
curl -s -X POST $BASE/sandbox/pay-in -H "content-type: application/json" \
  -H "authorization: Bearer $TOKEN" -H "Idempotency-Key: payin-001" \
  -d '{"amountKobo":60000000,"reference":"payin-001"}'
```

## 6. Balances, transfers, history

```bash
curl -s $BASE/wallets -H "authorization: Bearer $TOKEN"
curl -s $BASE/transfers -H "authorization: Bearer $TOKEN"
curl -s $BASE/pay-cycles -H "authorization: Bearer $TOKEN"
curl -s $BASE/transactions -H "authorization: Bearer $TOKEN"
curl -s "$BASE/statements?from=2026-12-01&to=2026-12-31" -H "authorization: Bearer $TOKEN"
curl -s $BASE/notifications -H "authorization: Bearer $TOKEN"
```

## 7. Settle a transfer (sandbox, goes through the signed webhook handler)

```bash
curl -s -X POST $BASE/sandbox/transfers/<transfer-reference>/settle \
  -H "content-type: application/json" -H "authorization: Bearer $TOKEN" \
  -d '{"outcome":"success"}'

# Failure posts a reversal entry and a TRANSFER_FAILED notification
curl -s -X POST $BASE/sandbox/transfers/<transfer-reference>/settle \
  -H "content-type: application/json" -H "authorization: Bearer $TOKEN" \
  -d '{"outcome":"failed","reason":"sandbox test"}'
```

## 8. Manual pay-cycle trigger (never double-runs a cycle)

```bash
curl -s -X POST $BASE/pay-cycles/trigger -H "content-type: application/json" \
  -H "authorization: Bearer $TOKEN" -H "Idempotency-Key: trigger-2026-12" -d '{}'
```

## One-command demo

```bash
BASE_URL=$BASE DEMO_PASSWORD='<password>' npm run demo:flow -- you@example.com
```
