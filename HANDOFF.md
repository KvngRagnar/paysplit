# PaySplit agent handoff

## Project and stack

PaySplit is a backend-only API for a three-day assessment. It receives salary pay-ins, applies a user's priority split rules, moves savings internally, and pays beneficiaries. The stack is strict TypeScript, Fastify, PostgreSQL on Neon, Prisma 6, pg-boss, Zod, argon2id, jose JWT, Nodemailer, Vitest, and ESLint. Paystack is test-mode only; Prembly is used for sandbox KYC; collection accounts use a clearly labeled sandbox provider behind the `PaymentProvider` abstraction because Paystack DVAs are unavailable for this business.

## Rules

- Never read, print, log, or commit secrets or env files. The human loads their own `~/.paysplit.env`; agents must not open it or dump the process environment.
- Secrets are read in application code only through the Zod config module. Use test/sandbox provider keys.
- Money is integer kobo; never use floats.
- Ledger transactions are append-only and double-entry, with balanced debit and credit entries enforced by PostgreSQL triggers. Correct with reversals, not edits/deletes.
- Money-moving operations and provider/webhook ledger posts need stable idempotency keys/references.
- Demo scripts have one narrow exception: they may read a throwaway `DEMO_PASSWORD` from their process environment only; it is never hardcoded, logged, or written to a file.
- Use small commits with clear messages.

## Architecture

### Source modules

- `src/app.ts` — Fastify construction, raw JSON parser setup, generic error responses, safe unexpected-error logging, and `/health`.
- `src/config.ts` — Zod-validated process configuration and direct database URL loader.
- `src/server.ts` — production composition root; constructs providers, repositories, services, routes, and pg-boss.
- `src/auth/auth-repository.ts` — auth repository contracts and record types.
- `src/auth/auth-routes.ts` — signup, signin, refresh, signout, reset, `/me`, rate limiting, and auth preHandler.
- `src/auth/auth-service.ts` — argon2id password checks, JWT sessions, token rotation/reuse handling, reset and audit flow.
- `src/auth/mailer-password-reset-delivery.ts` — password-reset message and link construction.
- `src/auth/prisma-auth-repository.ts` — Prisma/PostgreSQL auth, token, and audit persistence.
- `src/core/core-repository.ts` — beneficiary, split rule, wallet, pay-cycle-setting, and collection-account contracts.
- `src/core/core-routes.ts` — authenticated core CRUD and wallet/settings/collection endpoints.
- `src/core/core-service.ts` — core validation, beneficiary account resolution, and collection provisioning.
- `src/core/prisma-core-repository.ts` — core persistence and ledger-derived wallet balances.
- `src/domain/reconciliation.ts` — pure ledger reconciliation checks.
- `src/domain/split-engine.ts` — pure deterministic kobo allocation engine.
- `src/kyc/kyc-provider.ts` — KYC provider contracts and provider errors.
- `src/kyc/kyc-repository.ts` — KYC persistence contract and status record.
- `src/kyc/kyc-routes.ts` — authenticated, rate-limited NIN, face, and status routes.
- `src/kyc/kyc-service.ts` — NIN/face checks, tier changes, audit writes, and privacy-safe warning logs.
- `src/kyc/prembly-kyc-provider.ts` — Prembly sandbox fetch integration.
- `src/kyc/prisma-kyc-repository.ts` — Prisma KYC and audit persistence.
- `src/mail/mailer.ts` — mailer interface, console mailer, and optional SMTP mailer.
- `src/plugins/paystack-raw-body.ts` — preserves raw Paystack webhook bytes and parses JSON safely.
- `src/providers/payment-provider.ts` — payment-provider types and Paystack API error.
- `src/providers/paystack-provider.ts` — Paystack test-mode resolve, recipient, transfer, verify, and signature calls; sandbox collection fallback selection.
- `src/providers/sandbox-collection-provider.ts` — deterministic labeled sandbox collection accounts.
- `src/reporting/reporting-repository.ts` — transfer, pay-cycle, transaction, receipt, and statement contracts.
- `src/reporting/prisma-reporting-repository.ts` — user-scoped ledger-derived reporting queries and formatting.
- `src/reporting/reporting-routes.ts` — authenticated reporting endpoints and query validation.
- `src/split/limits.ts` — demo disbursement tier caps.
- `src/split/prisma-split-repository.ts` — split, transfer, webhook, and ledger persistence.
- `src/split/split-orchestrator.ts` — pay-in/cycle claim, allocation, payout initiation, webhook transitions, and pending retry logic.
- `src/split/split-routes.ts` — Paystack webhook, sandbox pay-in, and sandbox/development retry endpoint.
- `src/split/transfer-retry-job.ts` — pg-boss queue initialization, one-minute scheduling, and contained scheduler errors.

### Migrations (in order)

1. `20261221000100_initial` — user, wallet, ledger, and split-rule base schema.
2. `20261221000200_hardening` — ledger immutability/balance protections, partial account uniqueness, split-rule checks, and reversal link.
3. `20261221000400_auth` — refresh/reset tokens, append-only audit log, and user auth/KYC fields.
4. `20261222000100_core` — beneficiaries, cycle settings, collection account, and split-rule destinations.
5. `20261222000200_split_runs` — cycles/runs, allocations, transfers, and webhook dedupe events.
6. `20261222000300_kyc` — KYC case storage.

Do not apply migrations as part of agent work unless explicitly asked.

### Routes

`Auth` below means bearer access-token authentication. Auth routes are rate-limited; signup/signin/refresh/signout/reset are public-token flows, and `/me` is authenticated. “Public” webhook routes verify signatures rather than bearer auth.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | Public | Health check |
| POST | `/auth/signup` | Public, rate-limited | Create account/session |
| POST | `/auth/signin` | Public, rate-limited | Sign in |
| POST | `/auth/refresh` | Refresh token, rate-limited | Rotate refresh/access tokens |
| POST | `/auth/signout` | Refresh token, rate-limited | Revoke presented refresh token |
| POST | `/auth/password/forgot` | Public, rate-limited | Request reset email; always returns 202 |
| POST | `/auth/password/reset` | Reset token, rate-limited | Consume reset token and revoke sessions |
| GET | `/me` | Auth | Current user |
| GET | `/beneficiaries` | Auth | List own beneficiaries |
| POST | `/beneficiaries` | Auth | Resolve and create beneficiary |
| PATCH | `/beneficiaries/:id` | Auth | Update own beneficiary |
| DELETE | `/beneficiaries/:id` | Auth | Soft-delete own beneficiary |
| GET | `/split-rules` | Auth | List own split rules |
| POST | `/split-rules` | Auth | Create split rule |
| PATCH | `/split-rules/:id` | Auth | Update own split rule |
| DELETE | `/split-rules/:id` | Auth | Delete own split rule |
| GET | `/wallets` | Auth | Ledger-derived wallet balances |
| GET | `/pay-cycle-settings` | Auth | Read cycle settings |
| PUT | `/pay-cycle-settings` | Auth | Update cycle settings |
| GET | `/collection-account` | Auth | Read own collection account |
| POST | `/collection-account` | Auth | Provision sandbox collection account |
| POST | `/kyc/nin` | Auth, KYC rate-limited | Submit NIN verification |
| POST | `/kyc/face` | Auth, KYC rate-limited | Enroll/verify face and liveness |
| GET | `/kyc/status` | Auth, KYC rate-limited | Read own KYC tier/status |
| POST | `/webhooks/paystack` | Public, HMAC signature required | Pay-in and transfer events |
| POST | `/sandbox/pay-in` | Auth; sandbox collection mode only | Inject signed sandbox pay-in; requires matching `Idempotency-Key` |
| POST | `/admin/transfers/retry-pending` | Auth; sandbox mode and development/test only | Manually retry pending transfers |
| GET | `/transfers` | Auth | Cursor-paged transfer list, optional status |
| GET | `/transfers/:id` | Auth | Own transfer details |
| GET | `/pay-cycles` | Auth | Cursor-paged split-run list with allocations |
| GET | `/pay-cycles/:id` | Auth | Own split run and allocation statuses/reasons |
| GET | `/transactions` | Auth | Cursor-paged wallet ledger history; optional date/type filters |
| GET | `/transactions/:id/receipt` | Auth | Receipt for own allocation or transfer |
| GET | `/statements?from=&to=` | Auth | Ledger-derived statement totals and entries |

There is no pay-cycle trigger route yet. The retry endpoint currently authenticates any user in eligible environments; the schema has no admin role.

### Pay-in and transfer flow

1. Paystack `charge.success` or the sandbox route enters the same signed webhook handler. Signature is HMAC-SHA512 over exact raw body bytes.
2. Webhook event key is deduplicated. The pay-in ledger transaction uses `pay-in:<reference>` and debits provider collection clearing / credits the user's available wallet.
3. A pay cycle is claimed once by `(userId, YYYY-MM)`. Every distinct pay-in is credited; later pay-ins in the same month do not split again.
4. The split engine uses integer kobo, fixed/percentage rules, priority and stable ordering. Allocation ledger entries debit available funds and credit savings (internal ledger-only) or beneficiary payout payable.
5. A transfer row and stable Paystack reference are stored before provider calls. If needed, create a NUBAN transfer recipient, save its `recipient_code`, then initiate a `source: balance` transfer with the stored reference. Provider failures leave a pending row and log safe warning fields.
6. `retryPendingTransfers()` selects pending transfers without provider codes, verifies each stored reference first, and only initiates again when Paystack returns not found. The pg-boss queue is created on startup and scheduled every minute. Failed retry runs log safely and the next schedule tick runs.
7. Transfer webhooks transition status monotonically and post settlement/reversal ledger entries. A successful webhook marks the transfer `SUCCESS`.

## Verification state

### Reported live observations

The human operator has reported these real-provider/database observations; they were not re-run by this handoff author:

- Paystack test-mode bank listing/account resolve/transfer endpoints are reachable.
- Paystack dedicated virtual-account provisioning returns HTTP 403 (`Dedicated NUBAN is not available for your business`). Collection accounts therefore use the labeled sandbox provider.
- Paystack `POST /transferrecipient` returns HTTP 400 `Cannot resolve account` for bank code `001` and account `0000000000`; this demo beneficiary pair is not payout-ready. Such transfers remain `PENDING` and the retry job warns once per tick.
- Five live integration issues were observed and fixed: stale Prisma client requiring `prisma generate`, raw SQL identifier quoting, calling void-returning `pg_advisory_xact_lock` through `$queryRaw`, inserting a `SplitRule` without `updatedAt`, and pg-boss requiring `createQueue` before worker/schedule registration.
- Runtime KYC raw SQL previously failed with PostgreSQL `42601` due to malformed/unquoted SQL; KYC repository was moved to Prisma client operations.

### Unit-tested only / not live-proven here

- Most route and service behavior uses in-memory repositories and fake providers. Current unit coverage exercises split arithmetic/property tests, auth/KYC behavior, webhook dedupe/transitions, retry logic, reporting pagination/ownership/receipts/statements, and scheduler behavior.
- Paystack provider tests mock `fetch`; the recipient failure case for bank `001` / account `0000000000` is the separate user-reported live test.
- New reporting Prisma queries, transfer retry SQL, actual provider-recipient acceptance, ledger posting against the deployed schema, and end-to-end KYC/split payout are not covered by in-memory tests.
- `npm run check:ledger` exists but was not run by agents because it needs a database. Run live integration checks only when the human chooses and supplies their own environment.

## Known policy and remaining gaps

- Tier caps are demo policy, not production risk policy: tier 0 is blocked; tier 1 is NGN 1,000,000 per run (`100_000_000` kobo); tier 2 is NGN 5,000,000 (`500_000_000` kobo).
- The sample demo flow uses account `0000000000`; Paystack cannot resolve it, so demo transfer records remain pending until a valid sandbox recipient pair is used or payout is routed through a clearly labeled sandbox payout provider.
- The Prisma CLI has four high-severity audit advisories, reported as build-time only. They have not been investigated in this repository work. Do not run an automatic major audit fix without reviewing its effects.
- Dedicated virtual accounts are unavailable for this business in Paystack test mode; the sandbox collection account is clearly labeled and cannot receive real money.

## Remaining work (priority order)

1. Fix demo transfers: use a provider-accepted test recipient/account pair, or add a clearly labeled sandbox payout provider behind `PaymentProvider`.
2. Perform a real Paystack signed webhook test using the public deployment URL.
3. Add configured pay-cycle scheduling and `POST /pay-cycles/trigger`; preserve the one-run-per-user/month idempotency rule.
4. Finish split-complete/transfer-failed/verification notifications and transactional emails, plus notification list/mark-read routes if still in scope.
5. Review auth, KYC, ledger, webhook, retry, and sensitive-data logging security.
6. Deploy to free Render. Ensure `postinstall` runs `prisma generate`, deployment runs `prisma migrate deploy`, and configure secret variable names in Render without committing values. Do not apply migrations from an agent unless requested.
7. Add OpenAPI/Swagger definitions for every route.
8. Add a Postman collection using placeholders only.
9. Write the project README.
10. Write the assessment tool-choice writeup.
11. Revisit `scripts/demo-flow.sh` after a valid Paystack sandbox beneficiary pair is available.

## Running locally

The human loads their own `~/.paysplit.env` into the process environment before starting the API; agents must never read that file. Required runtime config is validated in `src/config.ts`. For the demo script, set a throwaway `DEMO_PASSWORD` in the invoking process environment; the script never reads an env file.

```sh
npm run dev
npm test
npm run lint
npm run build
npm run check:ledger
npm run demo:flow -- demo3@example.com unique-run-id
```

`npm run check:ledger` is a database integration check and must be run only by the human against their chosen database. `npm run demo:flow` defaults to `http://localhost:3000`, `demo3@example.com`, and a timestamp run ID; set `BASE_URL` to target another host. It prints step names/statuses and final wallets, never auth tokens or password-bearing response bodies.
