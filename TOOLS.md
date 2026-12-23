# PaySplit tool-choice writeup

## Languages and frameworks
- **TypeScript (strict) on Node.** Integer-kobo money logic benefits from static typing, and strict mode catches unit mistakes early.
- **Fastify.** Fast, schema-friendly, and gives easy raw-body access, which webhook signature checks need.
- **Zod.** One validation layer for request bodies and for the environment config, which fails fast at startup.
- **Vitest and ESLint.** Fast tests, including property-based tests (fast-check) for the split engine.

## Data
- **PostgreSQL on Neon (free).** A ledger needs transactions, constraints and triggers. Triggers enforce balanced, append-only entries in the database itself, not only in application code.
- **Prisma 6.** Typed access and migrations. Raw SQL is used only where necessary.
- **pg-boss.** A durable job queue on the same Postgres, so no Redis is needed. It runs the daily pay-cycle job, the startup catch-up and the transfer-retry job.

## Security libraries
argon2id (password hashing), jose (JWT), Helmet and CORS, in-process rate limiting, Nodemailer behind a Mailer interface.

## Providers and sandboxes
- **Paystack (test mode):** real bank-account resolution for beneficiaries, plus implemented and unit-tested recipient, transfer, verify and webhook-signature code. Dedicated virtual accounts returned 403 `feature_unavailable`, and transfer recipients were rejected, for this test business. So the collection account and payouts run in clearly labeled sandbox providers behind a `PaymentProvider` interface, and switch with `COLLECTION_MODE` and `PAYOUT_MODE`.
- **Prembly (KYC sandbox):** NIN lookup plus face enrolment with liveness and 1:1 face verification. I chose it because Dojah signup was down during the build and it covers NIN, BVN-style lookups and liveness.
- **ZeptoMail SMTP:** supported through configuration. I did not use the credentials from the brief because they sat in a shared document, so emails use the console mailer unless SMTP is set.

## Platforms
- **Render (free web service, Frankfurt) and Neon (free, London).** Both free, and Render deploys straight from GitHub. Trade-off: free instances sleep when idle.
- **GitHub** for the public repository.

## How AI tools were used
Codex CLI wrote most of the code under strict rules in `AGENTS.md` (never read env files, integer money, append-only ledger). Claude was used for planning, code review and debugging from server logs. I ran every migration and every command that touched secrets myself, and secrets lived in a file outside the repo, entered into Render's dashboard by hand. Fake-repository tests missed seven real-database bugs, which were found by running the flow live against Neon: a stale Prisma client, raw SQL quoting, `void` results through `$queryRaw`, a missing `updatedAt` default, pg-boss queue creation, transaction timeouts and swallowed route errors.

## Why these trade-offs
The brief favours a smaller, correct API over a large, broken one. The ledger, idempotency and the split flow were proven live against a real database before breadth was added.
