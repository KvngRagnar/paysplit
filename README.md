# PaySplit API

Backend API and engine that routes a user's incoming salary into savings and transfers to beneficiaries, based on user-defined rules, executed on every pay cycle with a full double-entry money record.

- **Live API:** https://paysplit-hq1b.onrender.com (free Render tier, may take up to a minute to wake)
- **OpenAPI spec:** [`openapi.yaml`](openapi.yaml)
- **curl examples:** [`curl-examples.md`](curl-examples.md)
- **Tool-choice writeup:** [`TOOLS.md`](TOOLS.md)
- **Demo flow script:** `npm run demo:flow`

## Example

A user earns NGN 600,000 and sets rules: 10% to their mother, NGN 100,000 to their mother, NGN 50,000 to their brother, NGN 200,000 to savings. One pay-in of 60,000,000 kobo gives allocations of 6,000,000 + 10,000,000 + 5,000,000 + 20,000,000 kobo, and 19,000,000 kobo stays in the available wallet. Every movement is a balanced ledger transaction.

## Stack

TypeScript (strict), Node, Fastify, PostgreSQL on Neon, Prisma 6, pg-boss (job queue on Postgres), Zod, argon2id, JWT (jose), Nodemailer, Helmet, CORS, Vitest, ESLint. Providers: Paystack (test mode), Prembly (KYC sandbox). Hosting: Render free tier plus Neon free tier.

## Setup

```bash
npm ci
npx prisma generate
# set the environment variables below in your shell, never in the repo
npx prisma migrate deploy
npm run dev        # development
npm run build && npm start   # production
npm test
```

### Environment variables (names only)

`DATABASE_URL` (pooled), `DIRECT_URL` (direct, used by Prisma migrations), `JWT_SECRET` (32+ chars), `PAYSTACK_SECRET_KEY` (test key), `PREMBLY_API_KEY` (sandbox key), `NODE_ENV`, `COLLECTION_MODE` (sandbox), `PAYOUT_MODE` (sandbox), `ALLOW_SANDBOX_ROUTES`, `CORS_ORIGINS`, `ADMIN_USER_IDS`, `APP_BASE_URL`, and optional SMTP settings (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`). See `.env.example`. Secrets are read only through a Zod-validated config module and never logged.

## Architecture

- **Split engine** (`src/domain`): a pure function. Integer kobo, percentages in basis points, deterministic rounding, fixed rules before percentages, capped at available income, explicit skip reasons. Property-tested so allocations plus remainder equal income exactly.
- **Ledger:** append-only double-entry. Database triggers reject unbalanced transactions (deferred, at commit), single-entry transactions, updates, deletes and TRUNCATE. Balances are derived from entries. Reversals are new entries linked to the original. Proven against the live database by `npm run check:ledger`.
- **Pay-in flow:** a pay-in posts to the ledger under a unique idempotency key, claims the cycle `(userId, YYYY-MM)` with a unique constraint, snapshots the rules, runs the engine, posts allocations, creates transfers and initiates them with a stable reference. A second pay-in in the same cycle credits the wallet and does not split again.
- **Transfers:** the stable reference is the provider idempotency key. A failed or timed-out initiation leaves the transfer PENDING; a retry job first verifies the reference with the provider and only then re-initiates with the same reference, so a beneficiary is never paid twice.
- **Webhooks:** HMAC SHA512 over the raw body, constant-time comparison, deduplicated by event key, monotonic state transitions. Failure posts a reversal entry.
- **KYC and tiers:** Prembly NIN lookup plus face enrolment with liveness and face verification. Only a NIN hash and last 4 digits are stored. Tier 0 is blocked from disbursement; tier 1 up to NGN 1,000,000 per run; tier 2 up to NGN 5,000,000 (demo policy).
- **Scheduling:** pg-boss daily job plus a startup catch-up, using the same idempotent path as the manual `POST /pay-cycles/trigger`.
- **Notifications and email:** split completed, transfer failed, KYC result. Stored in a table and sent through a Mailer interface (console mailer unless SMTP is configured).
- **Security:** argon2id, rotating refresh tokens with reuse detection, hashed reset tokens, rate limits, Helmet, exact-origin CORS, ownership-scoped queries (other users' resources return 404), audit log, redacted logs, sandbox routes disabled in production unless explicitly allowed.

## Verification flow (demo)

`npm run demo:flow` with `BASE_URL` and `DEMO_PASSWORD` set runs: signup, KYC, beneficiaries, rules, collection account, pay-in, wallets.

## Known limitations

- **Collection account is a labeled SANDBOX account.** Paystack returned 403 `feature_unavailable` for Dedicated Virtual Accounts on this test business. The `PaymentProvider` interface lets `COLLECTION_MODE=paystack_dva` replace it.
- **Payouts run through a labeled sandbox provider.** Paystack test-mode transfer recipients were rejected for this business ("Cannot resolve account" and "can't make the transfer"). The real Paystack code (recipient, transfer, verify, signature check) is implemented and unit tested; set `PAYOUT_MODE=paystack` once transfers are enabled. In sandbox mode, `POST /sandbox/transfers/{reference}/settle` sends a signed event through the same webhook handler.
- Beneficiary bank resolution uses the real Paystack API.
- KYC uses Prembly sandbox (sample data). Dojah signup was unavailable.
- Free Render instances sleep when idle; rate limiting is in memory (single instance).
- 4 high npm audit advisories in the Prisma CLI's build-time chain; not on the request path.
- Tier caps are demo policy. BigInt amounts are JSON strings.
- Emails use the console mailer unless SMTP is configured.


Short demo video link : https://drive.google.com/file/d/1zUcUNktmwk9hTAq-tLb6QivF4u23tQwP/view?usp=sharing
