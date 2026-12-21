# Ledger and savings notes

All ledger amounts are integer kobo. Each ledger transaction is append-only, has a unique idempotency key, and must have at least two entries whose debit and credit totals match. PostgreSQL enforces balance at commit and rejects ledger entry or transaction updates and deletes. Corrections are new reversing transactions.

## Account normal sides

| Account | Normal side |
| --- | --- |
| Provider collection clearing | Debit |
| Provider settlement/cash | Debit |
| User available wallet | Credit |
| User savings wallet | Credit |
| Beneficiary payout payable | Credit |
| Provider payout clearing | Credit |
| Suspense | Debit |

## Initial posting map

- Pay-in: debit provider collection clearing; credit the user's available wallet.
- Split allocation: debit the available wallet; credit the savings wallet and/or beneficiary payout payable.
- Transfer initiated: debit beneficiary payout payable; credit provider payout clearing.
- Transfer settled: debit provider payout clearing; credit provider settlement/cash.
- Confirmed transfer failure: append reversing entries for transfer initiation.

Moving money to savings is an **internal ledger movement only**: debit the user's available wallet and credit the user's savings wallet in one balanced ledger transaction. It makes no Paystack API call and does not create a transfer recipient or payout.
