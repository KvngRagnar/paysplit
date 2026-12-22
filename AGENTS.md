# PaySplit rules
- NEVER read, print, or commit .env or any secret. Only .env.example is allowed.
- All secrets come from process.env via a validated config module. Never hardcode.
- Use payment-provider TEST/sandbox keys only.
- Money is stored as integer minor units (kobo). Never use floats for money.
- Every money-moving endpoint requires an Idempotency-Key.
- Write tests for the split engine before wiring it to the API.
- Commit in small steps with clear messages.

# Secrets and data handling (strict)
- Never ask me for, read, open, print, log, or echo any secret, API key, password, token, or credential. This includes ~/.paysplit.env, any .env file, and any shell environment dump.
- Never run commands that could reveal secrets (env, printenv, cat/less/grep on env files, echo $VAR).
- Never put a credential in code, tests, fixtures, docs, Postman collections, curl examples, commit messages, or logs. Use placeholders like <HEPAID_SECRET_KEY>.
- Reference secrets only by variable name through the zod-validated config module, and keep .env.example updated with names only.
- Never log request bodies containing passwords, tokens, BVN/NIN, or card or account data. Mask personal data in logs.
- If a secret seems to be needed, stop and tell me the variable name to set myself.
- Demo scripts may read a throwaway DEMO_PASSWORD from the process environment only; it is never hardcoded, logged or stored in a file.

# Ledger rules (strict)
- The money record is an append-only double-entry ledger: every transaction has two or more entries, and the debits must equal the credits exactly. Enforce this in the database (constraint or trigger) as well as in code.
- Amounts are integer kobo. Entries are never updated or deleted, and corrections are new reversing entries.
- Balances are derived from entries and must reconcile to wallet and account totals. Add a reconciliation check and tests.
- Every provider call and webhook maps to ledger transactions that carry a unique idempotency key.
