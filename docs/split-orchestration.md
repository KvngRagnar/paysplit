# Split orchestration

`POST /webhooks/paystack` verifies the raw request body against `x-paystack-signature`, deduplicates provider events, then processes pay-ins or transfer state changes. Pay-in ledger entries use `pay-in:<reference>`; a second distinct pay-in in a user's existing `YYYY-MM` cycle credits the available wallet but does not split again.

`POST /sandbox/pay-in` is authenticated and available only when `COLLECTION_MODE=sandbox`. It requires an `Idempotency-Key` equal to the body `reference`, creates a signed sandbox pay-in event, and sends it through the same webhook handler. Its response includes `sandboxOnly: true`. Sandbox collection accounts cannot receive real money.

Tier 0 disbursements are held in the available wallet until KYC reaches tier 1. Tier 1 is capped at 100,000,000 kobo per run; tier 2 is capped at 500,000,000 kobo. Funds above a tier cap remain available. Transfer initiation failures remain pending with their original stable reference for later status reconciliation.
