import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { AuthError } from '../src/auth/auth-service.js';
import type { AuthUser } from '../src/auth/auth-repository.js';
import { registerReportingRoutes } from '../src/reporting/reporting-routes.js';
import type {
  PayCycleView,
  ReceiptView,
  ReportingPage,
  ReportingRepository,
  StatementView,
  TransactionView,
  TransferView,
} from '../src/reporting/reporting-repository.js';
import { summarizeStatementWallets } from '../src/reporting/reporting-repository.js';
import { PrismaReportingRepository } from '../src/reporting/prisma-reporting-repository.js';
import type { PrismaClient } from '@prisma/client';

const userA = '11111111-1111-4111-8111-111111111111';
const userB = '22222222-2222-4222-8222-222222222222';
const ids = [
  '33333333-3333-4333-8333-333333333331',
  '33333333-3333-4333-8333-333333333332',
  '33333333-3333-4333-8333-333333333333',
];
const now = new Date('2026-12-22T12:00:00Z');
const transfer = (id: string, status: string): TransferView => ({
  id, beneficiaryName: 'Mother', accountLast4: '0000', amountKobo: '10000000', status,
  failureReason: status === 'FAILED' ? 'declined' : null, reference: `ref-${id}`, createdAt: now, updatedAt: now,
});
const cycle = (id: string): PayCycleView => ({
  id, cycleKey: '2026-12', amountKobo: '60000000', status: 'PROCESSING', createdAt: now, completedAt: null,
  allocations: [{ id: ids[2]!, destinationType: 'BENEFICIARY', beneficiaryId: ids[1]!, beneficiaryName: 'Mother', accountLast4: '0000', amountKobo: '10000000', status: 'ALLOCATED', skipReason: null,
    transfer: { id: ids[0]!, reference: 'pending-ref', status: 'PENDING' } }],
});
const page = <T extends { id: string }>(items: T[], cursor: string | undefined, limit: number): ReportingPage<T> => {
  const start = cursor === undefined ? 0 : Math.max(0, items.findIndex((item) => item.id === cursor) + 1);
  const selected = items.slice(start, start + limit);
  return { items: selected, nextCursor: start + limit < items.length ? selected.at(-1)?.id ?? null : null };
};

class MemoryReportingRepository implements ReportingRepository {
  transfers = new Map<string, { userId: string; item: TransferView }>();
  cycles = new Map<string, { userId: string; item: PayCycleView }>();
  receipts = new Map<string, { userId: string; item: ReceiptView }>();
  transactions = new Map<string, { userId: string; item: TransactionView }>();
  statement: StatementView = {
    from: now, to: now, openingBalanceKobo: '100', closingBalanceKobo: '130', totalCreditsKobo: '50', totalDebitsKobo: '20', wallets: [], entries: [],
  };

  async listTransfers(userId: string, options: { cursor?: string; limit: number; status?: string }): Promise<ReportingPage<TransferView>> {
    const items = [...this.transfers.values()].filter((item) => item.userId === userId && (options.status === undefined || item.item.status === options.status)).map((item) => item.item);
    return page(items, options.cursor, options.limit);
  }
  async getTransfer(userId: string, id: string): Promise<TransferView | null> {
    const found = this.transfers.get(id); return found?.userId === userId ? found.item : null;
  }
  async listPayCycles(userId: string, options: { cursor?: string; limit: number }): Promise<ReportingPage<PayCycleView>> {
    const items = [...this.cycles.values()].filter((item) => item.userId === userId).map((item) => item.item);
    return page(items, options.cursor, options.limit);
  }
  async getPayCycle(userId: string, id: string): Promise<PayCycleView | null> {
    const found = this.cycles.get(id); return found?.userId === userId ? found.item : null;
  }
  async listTransactions(userId: string, options: { cursor?: string; limit: number; from?: Date; to?: Date; type?: string }): Promise<ReportingPage<TransactionView>> {
    const items = [...this.transactions.values()].filter((entry) => entry.userId === userId
      && (options.type === undefined || entry.item.type === options.type)
      && (options.from === undefined || entry.item.createdAt >= options.from)
      && (options.to === undefined || entry.item.createdAt <= options.to)).map((entry) => entry.item);
    return page(items, options.cursor, options.limit);
  }
  async getReceipt(userId: string, id: string): Promise<ReceiptView | null> {
    const found = this.receipts.get(id); return found?.userId === userId ? found.item : null;
  }
  async getStatement(userId: string, from: Date, to: Date): Promise<StatementView> {
    void userId; return { ...this.statement, from, to };
  }
}

const authUser = (id: string): AuthUser => ({ id, email: `${id}@example.test`, passwordHash: 'unused', emailVerifiedAt: null, status: 'ACTIVE', kycTier: 1 });
const apps: ReturnType<typeof buildApp>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });
const setup = (repository = new MemoryReportingRepository()): { app: ReturnType<typeof buildApp>; repository: MemoryReportingRepository } => {
  const app = buildApp(); apps.push(app);
  registerReportingRoutes(app, repository, { authenticate: async (header) => {
    if (header === 'Bearer a') return authUser(userA);
    if (header === 'Bearer b') return authUser(userB);
    throw new AuthError(401, 'UNAUTHORIZED', 'Authentication is required');
  } });
  return { app, repository };
};
const call = async (app: ReturnType<typeof buildApp>, url: string, token = 'a'): Promise<import('light-my-request').Response> =>
  app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

describe('reporting routes', () => {
  it('paginates and filters transfers and transactions with user-scoped results', async () => {
    const { app, repository } = setup();
    repository.transfers.set(ids[0]!, { userId: userA, item: transfer(ids[0]!, 'PENDING') });
    repository.transfers.set(ids[1]!, { userId: userA, item: transfer(ids[1]!, 'PENDING') });
    repository.transfers.set(ids[2]!, { userId: userB, item: transfer(ids[2]!, 'PENDING') });
    const first = await call(app, '/transfers?status=PENDING&limit=1');
    expect(first.statusCode).toBe(200);
    expect(first.json().transfers).toHaveLength(1);
    expect(first.json().nextCursor).toBe(ids[0]);
    expect(first.body).not.toContain(ids[2]!);

    repository.transactions.set(ids[0]!, { userId: userA, item: { id: ids[0]!, amountKobo: '500', direction: 'CREDIT', type: 'PAY_IN', description: 'Income received', createdAt: now } });
    repository.transactions.set(ids[1]!, { userId: userA, item: { id: ids[1]!, amountKobo: '200', direction: 'DEBIT', type: 'SPLIT_ALLOCATION', description: 'Split allocation', createdAt: now } });
    const txPage = await call(app, '/transactions?type=PAY_IN&limit=1');
    expect(txPage.statusCode).toBe(200);
    expect(txPage.json().transactions).toMatchObject([{ amountKobo: '500', type: 'PAY_IN' }]);
  });

  it('returns 404 for another user and exposes pending transfer and pay-cycle details', async () => {
    const { app, repository } = setup();
    repository.transfers.set(ids[0]!, { userId: userB, item: transfer(ids[0]!, 'PENDING') });
    repository.cycles.set(ids[1]!, { userId: userB, item: cycle(ids[1]!) });
    expect((await call(app, `/transfers/${ids[0]}`)).statusCode).toBe(404);
    expect((await call(app, `/pay-cycles/${ids[1]}`)).statusCode).toBe(404);

    repository.transfers.set(ids[0]!, { userId: userA, item: transfer(ids[0]!, 'PENDING') });
    repository.cycles.set(ids[1]!, { userId: userA, item: cycle(ids[1]!) });
    const pendingTransfer = await call(app, `/transfers/${ids[0]}`);
    expect(pendingTransfer.statusCode).toBe(200);
    expect(pendingTransfer.json().transfer.status).toBe('PENDING');
    expect(pendingTransfer.body).not.toContain('0000000000');
    const pendingCycle = await call(app, `/pay-cycles/${ids[1]}`);
    expect(pendingCycle.statusCode).toBe(200);
    expect(pendingCycle.json().payCycle.allocations[0]).toMatchObject({ status: 'ALLOCATED', skipReason: null, transfer: { status: 'PENDING' } });
  });

  it('returns pending, settled and reversed receipts without full account numbers', async () => {
    const { app, repository } = setup();
    const receiptStates: ReceiptView['status'][] = ['pending', 'settled', 'reversed'];
    for (const [index, status] of receiptStates.entries()) {
      repository.receipts.set(ids[index]!, { userId: userA, item: {
        reference: `receipt-${status}`, amountKobo: '10000000', beneficiaryName: 'Mother', accountLast4: '0000', status,
        createdAt: now, updatedAt: now,
      } });
    }
    for (let index = 0; index < 3; index += 1) {
      const response = await call(app, `/transactions/${ids[index]}/receipt`);
      expect(response.statusCode).toBe(200);
      expect(response.json().receipt.status).toBe(receiptStates[index]);
      expect(response.body).not.toContain('0000000000');
    }
    repository.receipts.set(ids[2]!, { userId: userB, item: { reference: 'private', amountKobo: '1', beneficiaryName: null, accountLast4: null, status: 'pending', createdAt: now, updatedAt: now } });
    expect((await call(app, `/transactions/${ids[2]}/receipt`)).statusCode).toBe(404);
  });

  it('returns ledger statement totals satisfying opening plus credits minus debits equals closing', async () => {
    const { app, repository } = setup();
    repository.statement = {
      from: now, to: now, openingBalanceKobo: '1000', totalCreditsKobo: '500', totalDebitsKobo: '200', closingBalanceKobo: '1300',
      wallets: [],
      entries: [{ id: ids[0]!, transactionId: ids[1]!, amountKobo: '500', direction: 'CREDIT', type: 'PAY_IN', description: 'Income received', createdAt: now }],
    };
    const response = await call(app, '/statements?from=2026-12-01&to=2026-12-31');
    expect(response.statusCode).toBe(200);
    const statement = response.json().statement;
    expect(BigInt(statement.openingBalanceKobo) + BigInt(statement.totalCreditsKobo) - BigInt(statement.totalDebitsKobo)).toBe(BigInt(statement.closingBalanceKobo));
    expect(statement.entries).toHaveLength(1);
  });

  it('excludes internal available-to-savings movements from statement totals while retaining wallet balances', () => {
    const summary = summarizeStatementWallets([
      { walletId: ids[0]!, type: 'AVAILABLE', openingBalanceKobo: '1000', closingBalanceKobo: '880', totalCreditsKobo: '0', totalDebitsKobo: '20', internalCreditsKobo: '0', internalDebitsKobo: '100' },
      { walletId: ids[1]!, type: 'SAVINGS', openingBalanceKobo: '0', closingBalanceKobo: '100', totalCreditsKobo: '0', totalDebitsKobo: '0', internalCreditsKobo: '100', internalDebitsKobo: '0' },
    ]);
    expect(summary).toEqual({ openingBalanceKobo: '1000', closingBalanceKobo: '980', totalCreditsKobo: '0', totalDebitsKobo: '20' });
    expect(BigInt(summary.openingBalanceKobo) + BigInt(summary.totalCreditsKobo) - BigInt(summary.totalDebitsKobo)).toBe(BigInt(summary.closingBalanceKobo));
  });

  it('filters savings allocation ledger movements out of repository statement totals', async () => {
    const availableId = ids[0]!;
    const savingsId = ids[1]!;
    const aggregates: Array<Record<string, unknown>> = [];
    const fakeClient = {
      splitAllocation: { findMany: async () => [{ id: 'saving-allocation' }] },
      wallet: { findMany: async () => [{ id: availableId, type: 'AVAILABLE' }, { id: savingsId, type: 'SAVINGS' }] },
      ledgerEntry: {
        aggregate: async (args: Record<string, unknown>) => {
          aggregates.push(args);
          const where = args.where as Record<string, unknown>;
          const account = where.account as Record<string, unknown>;
          const walletId = account.walletId;
          const isInternal = where.transaction !== undefined;
          const isExternalFilter = where.NOT !== undefined;
          const isOpening = (where.createdAt as Record<string, unknown>).lt !== undefined;
          if (isOpening) return { _sum: { creditKobo: walletId === availableId ? 1_000n : 0n, debitKobo: 0n } };
          if (isInternal) return { _sum: { creditKobo: walletId === savingsId ? 100n : 0n, debitKobo: walletId === availableId ? 100n : 0n } };
          if (isExternalFilter) return { _sum: { creditKobo: 0n, debitKobo: walletId === availableId ? 20n : 0n } };
          return { _sum: { creditKobo: walletId === savingsId ? 100n : 0n, debitKobo: walletId === availableId ? 120n : 0n } };
        },
        findMany: async () => [{ id: ids[2]!, transactionId: ids[0]!, debitKobo: 20n, creditKobo: 0n, createdAt: now, transaction: { source: 'TRANSFER_FAILED' } }],
      },
    } as unknown as PrismaClient;
    const statement = await new PrismaReportingRepository(fakeClient).getStatement(userA, now, now);
    expect(statement.totalCreditsKobo).toBe('0');
    expect(statement.totalDebitsKobo).toBe('20');
    expect(statement.closingBalanceKobo).toBe('980');
    expect(statement.wallets).toHaveLength(2);
    expect(statement.wallets[0]?.internalDebitsKobo).toBe('100');
    expect(aggregates.some((args) => (args.where as Record<string, unknown>).NOT !== undefined)).toBe(true);
  });
});
