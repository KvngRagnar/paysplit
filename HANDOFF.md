# PaySplit agent handoff

## Project and stack

PaySplit is a backend-only API for a three-day assessment. It receives salary pay-ins, applies a user's priority split rules, moves savings internally, and pays beneficiaries. The stack is strict TypeScript, Fastify, PostgreSQL on Neon, Prisma 6, pg-boss, Zod, argon2id, jose JWT, Nodemailer, Vitest, and ESLint. Paystack is test-mode only; Prembly is used for sandbox KYC; collection accounts use a clearly labeled sandbox provider behind the `PaymentProvider` abstraction because Paystack DVAs are unavailable for this business.

## Status

### Done and proven live

These are operator-reported live results; this handoff update did not access the database or re-run them:

- Sandbox payout settlement was exercised through the shared webhook path. Success posted settlement ledger entries; failure posted the ledger reversal.
- Transaction history and statements are working against the live deployment/database.
- Demo wallet balances were reported as `25,000,000` kobo available and `20,000,000` kobo savings for `demo3`.
- Migration `20261222000400_notifications` is reported as applied by the operator.

### Built, not yet proven live

- `POST /pay-cycles/trigger` with `Idempotency-Key`, using the current-cycle claim and available wallet balance.
- Daily pg-boss pay-cycle scheduling and startup catch-up for passed cycle days.
- `GET /notifications`, `POST /notifications/:id/read`, notification creation, and email delivery for split completion, transfer failure, and KYC results. These paths are unit-tested; live delivery is unverified.
- Security changes from the current review are unit-tested but not yet verified on the live deployment: Helmet headers, exact-origin CORS, production sandbox-route gates, and route burst limits.

### Security review results

- Audited all registered routes. Protected user resources use authenticated identity; repository queries scope ownership. Fixed sandbox transfer settlement to verify `reference` ownership in the database query and return 404 for another user's transfer.
- Auth routes use a 20-request/minute IP limit, KYC routes use 8/minute, and the Paystack webhook uses 60/minute at `onRequest` before JSON body parsing. Burst tests prove each returns 429.
- These rate counters are in process memory. They work for the current single-instance demo; multiple replicas need a shared rate-limit store to enforce a global quota.
- Added Helmet and an exact HTTP(S)-origin CORS allowlist. `CORS_ORIGINS` is optional; no browser origin is allowed when it is unset.
- `/sandbox/*` and `/admin/*` routes are hidden in production unless `ALLOW_SANDBOX_ROUTES=true`. The global retry endpoint is sandbox-payout-only; in production it also requires the caller UUID in `ADMIN_USER_IDS`.
- Extended log/audit tests to cover passwords, opaque tokens, NINs, full account numbers, images, and API-key-like values. Audit metadata is limited to status/reason fields; global error logging redacts request-body values and credential-bearing URLs.
- No database or env file was accessed and no migration was applied for this review.

### Remaining (priority order)

1. Live-test the pay-cycle trigger and notifications/emails.
2. Deploy to Render: configure `postinstall` to run `prisma generate`, deploy migrations with `prisma migrate deploy`, and configure env variable names only in documentation (never values).
3. Add the OpenAPI/Swagger specification.
4. Add a Postman collection with placeholders only.
5. Write the README.
6. Write the assessment tool-choice writeup.
7. Run/finalize the demo script against the deployed sandbox setup.

Security review and code fixes are complete for this step. Production deployment configuration still needs operator verification.
Baseline commit before this security step: `59bac90855ea05df77cdb4b838f99c26d767f614`.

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

- `src/app.ts` — Fastify construction, Helmet/CORS registration, raw JSON parser setup, generic error responses, safe unexpected-error logging, and `/health`.
- `src/config.ts` — Zod-validated process configuration, exact CORS origin parsing, sandbox route override, admin UUID allowlist, and direct database URL loader.
- `src/security/rate-limit.ts` — process-local IP rate limiter shared by auth, KYC, and webhook routes.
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
- `src/notifications/notification-repository.ts` — notification persistence and delivery contracts.
- `src/notifications/prisma-notification-repository.ts` — user-scoped notification persistence.
- `src/notifications/notification-service.ts` — notification creation and best-effort email delivery with safe failure logs.
- `src/notifications/notification-routes.ts` — authenticated notification list and mark-read routes.
- `src/plugins/paystack-raw-body.ts` — preserves raw Paystack webhook bytes and parses JSON safely.
- `src/providers/payment-provider.ts` — payment-provider types and Paystack API error.
- `src/providers/paystack-provider.ts` — Paystack test-mode resolve, recipient, transfer, verify, and signature calls; sandbox collection fallback selection.
- `src/providers/sandbox-collection-provider.ts` — deterministic labeled sandbox collection accounts.
- `src/providers/sandbox-payout-provider.ts` — deterministic, idempotent, clearly labeled sandbox recipients and transfers.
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
7. `20261222000400_notifications` — user-scoped in-app notifications. The operator reports that this migration is applied live.

Do not apply migrations as part of agent work unless explicitly asked.

### Routes

`Auth` below means bearer access-token authentication. Auth routes are rate-limited; signup/signin/refresh/signout/reset are public-token flows, and `/me` is authenticated. “Public” webhook routes verify signatures rather than bearer auth.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | Public | Health check |
| POST | `/auth/signup` | Public, 20/minute IP limit | Create account/session |
| POST | `/auth/signin` | Public, 20/minute IP limit | Sign in |
| POST | `/auth/refresh` | Refresh token, 20/minute IP limit | Rotate refresh/access tokens |
| POST | `/auth/signout` | Refresh token, 20/minute IP limit | Revoke presented refresh token |
| POST | `/auth/password/forgot` | Public, 20/minute IP limit | Request reset email; always returns 202 |
| POST | `/auth/password/reset` | Reset token, 20/minute IP limit | Consume reset token and revoke sessions |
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
| POST | `/pay-cycles/trigger` | Auth; `Idempotency-Key` required | Run the current cycle from available wallet balance; existing claim returns its run |
| GET | `/collection-account` | Auth | Read own collection account |
| POST | `/collection-account` | Auth | Provision sandbox collection account |
| POST | `/kyc/nin` | Auth, 8/minute IP limit | Submit NIN verification |
| POST | `/kyc/face` | Auth, 8/minute IP limit | Enroll/verify face and liveness |
| GET | `/kyc/status` | Auth, 8/minute IP limit | Read own KYC tier/status |
| POST | `/webhooks/paystack` | Public, HMAC signature required, 60/minute IP limit | Pay-in and transfer events |
| POST | `/sandbox/pay-in` | Auth; sandbox collection mode only | Inject signed sandbox pay-in; requires matching `Idempotency-Key` |
| POST | `/admin/transfers/retry-pending` | Auth; sandbox payout only; production also needs `ALLOW_SANDBOX_ROUTES=true` and caller in `ADMIN_USER_IDS` | Manually retry pending transfers |
| POST | `/sandbox/transfers/:reference/settle` | Auth and owner-scoped; `PAYOUT_MODE=sandbox`; production needs `ALLOW_SANDBOX_ROUTES=true` | Inject a signed sandbox success/failure event through the Paystack webhook handler |
| GET | `/transfers` | Auth | Cursor-paged transfer list, optional status |
| GET | `/transfers/:id` | Auth | Own transfer details |
| GET | `/pay-cycles` | Auth | Cursor-paged split-run list with allocations |
| GET | `/pay-cycles/:id` | Auth | Own split run and allocation statuses/reasons |
| GET | `/transactions` | Auth | Cursor-paged wallet ledger history; optional date/type filters |
| GET | `/transactions/:id/receipt` | Auth | Receipt for own allocation or transfer |
| GET | `/statements?from=&to=` | Auth | Ledger-derived statement totals and entries |
| GET | `/notifications` | Auth | List the user's notifications |
| POST | `/notifications/:id/read` | Auth | Mark an owned notification read |

Pay-cycle settings GET/PUT already existed before the scheduler work. The retry endpoint currently authenticates any user in eligible environments; the schema has no admin role.

### Pay-in and transfer flow

1. Paystack `charge.success` or the sandbox route enters the same signed webhook handler. Signature is HMAC-SHA512 over exact raw body bytes.
2. Webhook event key is deduplicated. The pay-in ledger transaction uses `pay-in:<reference>` and debits provider collection clearing / credits the user's available wallet.
3. A pay cycle is claimed once by `(userId, YYYY-MM)`. Every distinct pay-in is credited; later pay-ins in the same month do not split again.
4. The split engine uses integer kobo, fixed/percentage rules, priority and stable ordering. Allocation ledger entries debit available funds and credit savings (internal ledger-only) or beneficiary payout payable.
5. A transfer row and stable Paystack reference are stored before provider calls. If needed, create a NUBAN transfer recipient, save its `recipient_code`, then initiate a `source: balance` transfer with the stored reference. Provider failures leave a pending row and log safe warning fields.
6. `retryPendingTransfers()` selects pending transfers without provider codes, verifies each stored reference first, and only initiates again when Paystack returns not found. The pg-boss queue is created on startup and scheduled every minute. Failed retry runs log safely and the next schedule tick runs.
7. Transfer webhooks transition status monotonically and post settlement/reversal ledger entries. A successful webhook marks the transfer `SUCCESS`.
8. The sandbox payout provider accepts transfers idempotently by stable reference. The authenticated settle route signs a `transfer.success` or `transfer.failed` event and feeds it into the same webhook handler; failure reverses the allocation ledger movement.
9. A manual cycle trigger and scheduler both read the available wallet and call the same split path. The database claim `(userId, YYYY-MM)` prevents a second run. Startup catch-up selects enabled settings whose day has passed this month and whose cycle remains unclaimed.
10. Statement overall credits/debits omit internal available-to-savings movements. The wallet breakdown retains internal credit/debit amounts so each wallet's closing balance remains traceable.

Notifications are persisted in `Notification` and emails use the configured `Mailer`. Email failures log only notification type and error name; they do not block the operation. Live notification/email delivery has not yet been confirmed.

## Verification state

### Reported live observations

The human operator has reported these real-provider/database observations; they were not re-run by this handoff author:

- Paystack test-mode bank listing/account resolve/transfer endpoints are reachable.
- Paystack dedicated virtual-account provisioning returns HTTP 403 (`Dedicated NUBAN is not available for your business`). Collection accounts therefore use the labeled sandbox provider.
- Paystack `POST /transferrecipient` returns HTTP 400 `Cannot resolve account` for bank code `001` and account `0000000000`; this demo beneficiary pair is not payout-ready. Such transfers remain `PENDING` and the retry job warns once per tick.
- Paystack test transfers are still blocked for the reported recipient pairs (bank `001` / `0000000000` and bank `057`). Sandbox payout settlement is proven live and should be used for end-to-end payout demos until Paystack account activation and accepted recipient details are available.
- Five live integration issues were observed and fixed: stale Prisma client requiring `prisma generate`, raw SQL identifier quoting, calling void-returning `pg_advisory_xact_lock` through `$queryRaw`, inserting a `SplitRule` without `updatedAt`, and pg-boss requiring `createQueue` before worker/schedule registration.
- Runtime KYC raw SQL previously failed with PostgreSQL `42601` due to malformed/unquoted SQL; KYC repository was moved to Prisma client operations.

### Built but not live-proven

- Most route and service behavior uses in-memory repositories and fake providers. Current unit coverage exercises split arithmetic/property tests, auth/KYC behavior, webhook dedupe/transitions, retry logic, reporting pagination/ownership/receipts/statements, and scheduler behavior.
- Paystack provider tests mock `fetch`; the recipient failure case for bank `001` / account `0000000000` is the separate user-reported live test.
- Pay-cycle trigger, daily job, startup catch-up, notification routes, notification creation, and email behavior are built and unit-tested, but still need live testing.
- New reporting Prisma queries, transfer retry SQL, actual provider-recipient acceptance, ledger posting against the deployed schema, and end-to-end KYC/split payout are not covered by in-memory tests.
- `npm run check:ledger` exists but was not run by agents because it needs a database. Run live integration checks only when the human chooses and supplies their own environment.

## Known policy and remaining gaps

- Tier caps are demo policy, not production risk policy: tier 0 is blocked; tier 1 is NGN 1,000,000 per run (`100_000_000` kobo); tier 2 is NGN 5,000,000 (`500_000_000` kobo).
- The sample demo flow uses account `0000000000`; Paystack cannot resolve it, so demo transfer records remain pending until a valid sandbox recipient pair is used or payout is routed through a clearly labeled sandbox payout provider.
- The Prisma CLI has four high-severity audit advisories, reported as build-time only. They have not been investigated in this repository work. Do not run an automatic major audit fix without reviewing its effects.
- Dedicated virtual accounts are unavailable for this business in Paystack test mode; the sandbox collection account is clearly labeled and cannot receive real money.

## Latest implementation state

The prioritized remaining tasks are listed in the Status section above. Sandbox payouts, pay-cycle triggers/scheduling, notifications, and statement wallet breakdowns are now implemented. Live confirmation is still outstanding for the trigger/scheduler and notification/email paths.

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
