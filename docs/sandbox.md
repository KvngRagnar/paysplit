# Sandbox payout and collection behavior

The default `PAYOUT_MODE=sandbox` routes transfer recipient creation, transfer initiation, and transfer verification to the in-process sandbox payout provider. It returns clearly labeled `SANDBOX ONLY` recipient and transfer results, and repeated transfer initiation with the same reference returns the same transfer without contacting Paystack. `POST /sandbox/transfers/:reference/settle` injects a signed success or failure event into the same handler used by Paystack webhooks, so the regular dedupe, state transition, and ledger posting paths are exercised.

`POST /sandbox/pay-in` remains the sandbox collection path. Collection and payout modes are independent; Paystack account-name resolution continues to call the real Paystack test API.

Real Paystack transfers require the Paystack business account to have transfers activated. Until that activation is available, use the labeled sandbox payout provider for end-to-end demonstrations. Sandbox operations do not move real funds.
