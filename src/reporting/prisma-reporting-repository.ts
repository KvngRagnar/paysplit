import type { PrismaClient } from '@prisma/client';
import type {
  AllocationView,
  PayCycleView,
  ReceiptView,
  ReportingPage,
  ReportingRepository,
  StatementEntry,
  StatementView,
  TransactionView,
  TransferView,
  WalletStatementView,
} from './reporting-repository.js';
import { summarizeStatementWallets } from './reporting-repository.js';

type Delegate = {
  findMany(args: Record<string, unknown>): Promise<unknown[]>;
  findFirst(args: Record<string, unknown>): Promise<unknown | null>;
  aggregate(args: Record<string, unknown>): Promise<unknown>;
};
type ReportingPrismaApi = {
  transfer: Delegate;
  splitRun: Delegate;
  ledgerTransaction: Delegate;
  ledgerEntry: Delegate;
  wallet: Delegate;
  splitAllocation: Delegate;
};
type Row = Record<string, unknown>;

const prismaApi = (prisma: PrismaClient): ReportingPrismaApi => prisma as unknown as ReportingPrismaApi;
const row = (value: unknown): Row => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('Invalid reporting row');
  return value as Row;
};
const nullableString = (value: unknown): string | null => typeof value === 'string' ? value : null;
const dateValue = (value: unknown): Date => value instanceof Date ? value : new Date(String(value));
const nullableDate = (value: unknown): Date | null => value === null ? null : dateValue(value);
const kobo = (value: unknown): string => typeof value === 'bigint' || typeof value === 'number' || typeof value === 'string'
  ? String(value)
  : '0';
const page = <T extends { id: string }>(values: unknown[], limit: number, map: (value: unknown) => T): ReportingPage<T> => {
  const mapped = values.map(map);
  const hasMore = mapped.length > limit;
  const items = hasMore ? mapped.slice(0, limit) : mapped;
  return { items, nextCursor: hasMore ? items.at(-1)?.id ?? null : null };
};

const transferView = (value: unknown): TransferView => {
  const item = row(value);
  const beneficiary = row(item.beneficiary);
  return {
    id: String(item.id), beneficiaryName: String(beneficiary.name), accountLast4: String(beneficiary.accountLast4),
    amountKobo: kobo(item.amountKobo), status: String(item.status), failureReason: nullableString(item.failureReason),
    reference: String(item.reference), createdAt: dateValue(item.createdAt), updatedAt: dateValue(item.updatedAt),
  };
};

const allocationView = (value: unknown): AllocationView & { transfer: { id: string; reference: string; status: string } | null } => {
  const item = row(value);
  const beneficiaryValue = item.beneficiary;
  const beneficiary = beneficiaryValue === null || beneficiaryValue === undefined ? null : row(beneficiaryValue);
  const transferValue = item.transfer;
  const transferRow = transferValue === null || transferValue === undefined ? null : row(transferValue);
  return {
    id: String(item.id), destinationType: item.destinationType as 'BENEFICIARY' | 'SAVINGS',
    beneficiaryId: nullableString(item.beneficiaryId), beneficiaryName: beneficiary === null ? null : String(beneficiary.name),
    accountLast4: beneficiary === null ? null : String(beneficiary.accountLast4), amountKobo: kobo(item.amountKobo),
    status: String(item.status), skipReason: nullableString(item.skipReason),
    transfer: transferRow === null ? null : { id: String(transferRow.id), reference: String(transferRow.reference), status: String(transferRow.status) },
  };
};

const payCycleView = (value: unknown): PayCycleView => {
  const item = row(value);
  return {
    id: String(item.id), cycleKey: String(item.cycleKey), amountKobo: kobo(item.amountKobo), status: String(item.status),
    createdAt: dateValue(item.createdAt), completedAt: nullableDate(item.completedAt),
    allocations: (item.allocations as unknown[]).map(allocationView),
  };
};

const transferInclude = { beneficiary: { select: { name: true, accountLast4: true } } };
const cycleInclude = {
  allocations: {
    orderBy: [{ id: 'asc' }],
    include: { beneficiary: { select: { name: true, accountLast4: true } }, transfer: { select: { id: true, reference: true, status: true } } },
  },
};

const descriptionFor = (source: string): string => ({
  PAY_IN: 'Income received', SPLIT_ALLOCATION: 'Split allocation', TRANSFER_SETTLED: 'Transfer settled',
  TRANSFER_REVERSAL: 'Transfer failed and reversed', TRANSFER_SETTLEMENT_REVERSAL: 'Transfer settlement reversed',
}[source] ?? source.replaceAll('_', ' ').toLowerCase());

export class PrismaReportingRepository implements ReportingRepository {
  private readonly api: ReportingPrismaApi;

  public constructor(prisma: PrismaClient) { this.api = prismaApi(prisma); }

  public async listTransfers(userId: string, options: { cursor?: string; limit: number; status?: string }): Promise<ReportingPage<TransferView>> {
    const values = await this.api.transfer.findMany({
      where: { allocation: { splitRun: { userId } }, ...(options.status === undefined ? {} : { status: options.status }) },
      ...(options.cursor === undefined ? {} : { cursor: { id: options.cursor }, skip: 1 }),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: options.limit + 1, include: transferInclude,
    });
    return page(values, options.limit, transferView);
  }

  public async getTransfer(userId: string, id: string): Promise<TransferView | null> {
    const value = await this.api.transfer.findFirst({ where: { id, allocation: { splitRun: { userId } } }, include: transferInclude });
    return value === null ? null : transferView(value);
  }

  public async listPayCycles(userId: string, options: { cursor?: string; limit: number }): Promise<ReportingPage<PayCycleView>> {
    const values = await this.api.splitRun.findMany({
      where: { userId }, ...(options.cursor === undefined ? {} : { cursor: { id: options.cursor }, skip: 1 }),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: options.limit + 1, include: cycleInclude,
    });
    return page(values, options.limit, payCycleView);
  }

  public async getPayCycle(userId: string, id: string): Promise<PayCycleView | null> {
    const value = await this.api.splitRun.findFirst({ where: { userId, id }, include: cycleInclude });
    return value === null ? null : payCycleView(value);
  }

  public async listTransactions(userId: string, options: { cursor?: string; limit: number; from?: Date; to?: Date; type?: string }): Promise<ReportingPage<TransactionView>> {
    const entriesWhere = { account: { userId, walletId: { not: null } } };
    const where = {
      entries: { some: { ...entriesWhere } },
      ...(options.type === undefined ? {} : { source: options.type }),
      ...(options.from === undefined && options.to === undefined ? {} : { createdAt: {
        ...(options.from === undefined ? {} : { gte: options.from }), ...(options.to === undefined ? {} : { lte: options.to }),
      } }),
    };
    const values = await this.api.ledgerTransaction.findMany({
      where, ...(options.cursor === undefined ? {} : { cursor: { id: options.cursor }, skip: 1 }),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: options.limit + 1,
      include: { entries: { where: entriesWhere, include: { account: { select: { normalSide: true, wallet: { select: { type: true } } } } } } },
    });
    return page(values, options.limit, (value) => {
      const item = row(value);
      const entries = (item.entries as unknown[]).map(row);
      const debits = entries.reduce((total, entry) => total + BigInt(kobo(entry.debitKobo)), 0n);
      const credits = entries.reduce((total, entry) => total + BigInt(kobo(entry.creditKobo)), 0n);
      const direction: TransactionView['direction'] = debits > 0n && credits > 0n ? 'INTERNAL' : debits > 0n ? 'DEBIT' : 'CREDIT';
      const source = String(item.source);
      return { id: String(item.id), amountKobo: (debits > credits ? debits : credits).toString(), direction,
        type: source, description: descriptionFor(source), createdAt: dateValue(item.createdAt) };
    });
  }

  public async getReceipt(userId: string, id: string): Promise<ReceiptView | null> {
    const transferValue = await this.api.transfer.findFirst({
      where: { id, allocation: { splitRun: { userId } } },
      include: { beneficiary: { select: { name: true, accountLast4: true } } },
    });
    if (transferValue !== null) {
      const transfer = row(transferValue);
      const beneficiary = row(transfer.beneficiary);
      const transferStatus = String(transfer.status);
      return {
        reference: String(transfer.reference), amountKobo: kobo(transfer.amountKobo), beneficiaryName: String(beneficiary.name),
        accountLast4: String(beneficiary.accountLast4),
        status: transferStatus === 'PENDING' ? 'pending' : transferStatus === 'SUCCESS' ? 'settled' : 'reversed',
        createdAt: dateValue(transfer.createdAt), updatedAt: dateValue(transfer.updatedAt),
      };
    }
    const allocationValue = await this.api.splitRun.findFirst({
      where: { userId, allocations: { some: { id } } }, include: { allocations: { where: { id }, include: { beneficiary: { select: { name: true, accountLast4: true } }, transfer: true } } },
    });
    if (allocationValue === null) return null;
    const run = row(allocationValue);
    const allocation = row((run.allocations as unknown[])[0]);
    if (allocation.status === 'SKIPPED') return null;
    const allocationTransferValue = allocation.transfer;
    const transfer = allocationTransferValue === null || allocationTransferValue === undefined ? null : row(allocationTransferValue);
    const beneficiaryValue = allocation.beneficiary;
    const beneficiary = beneficiaryValue === null || beneficiaryValue === undefined ? null : row(beneficiaryValue);
    const transferStatus = transfer === null ? 'SUCCESS' : String(transfer.status);
    return {
      reference: transfer === null ? `${String(run.payInReference)}:allocation:${String(allocation.id)}` : String(transfer.reference),
      amountKobo: kobo(transfer?.amountKobo ?? allocation.amountKobo),
      beneficiaryName: beneficiary === null ? null : String(beneficiary.name),
      accountLast4: beneficiary === null ? null : String(beneficiary.accountLast4),
      status: transferStatus === 'PENDING' ? 'pending' : transferStatus === 'SUCCESS' ? 'settled' : 'reversed',
      createdAt: dateValue(transfer?.createdAt ?? run.createdAt),
      updatedAt: dateValue(transfer?.updatedAt ?? run.completedAt ?? run.createdAt),
    };
  }

  public async getStatement(userId: string, from: Date, to: Date): Promise<StatementView> {
    const savingAllocations = await this.api.splitAllocation.findMany({
      where: { destinationType: 'SAVINGS', splitRun: { userId } }, select: { id: true },
    });
    const savingsReferences = savingAllocations.map((value) => String(row(value).id));
    const internalWhere = savingsReferences.length === 0 ? undefined : {
      transaction: { is: { source: 'SPLIT_ALLOCATION', sourceReference: { in: savingsReferences } } },
    };
    const externalWhere = savingsReferences.length === 0 ? {} : {
      NOT: { transaction: { is: { source: 'SPLIT_ALLOCATION', sourceReference: { in: savingsReferences } } } },
    };
    const walletsRaw = await this.api.wallet.findMany({ where: { userId }, select: { id: true, type: true }, orderBy: { type: 'asc' } });
    const wallets: WalletStatementView[] = [];
    for (const walletValue of walletsRaw) {
      const wallet = row(walletValue);
      const walletEntries = { account: { userId, walletId: String(wallet.id) } };
      const openingAggregate = row(await this.api.ledgerEntry.aggregate({
        where: { ...walletEntries, createdAt: { lt: from } }, _sum: { creditKobo: true, debitKobo: true },
      }));
      const allRangeAggregate = row(await this.api.ledgerEntry.aggregate({
        where: { ...walletEntries, createdAt: { gte: from, lte: to } }, _sum: { creditKobo: true, debitKobo: true },
      }));
      const externalRangeAggregate = row(await this.api.ledgerEntry.aggregate({
        where: { ...walletEntries, ...externalWhere, createdAt: { gte: from, lte: to } }, _sum: { creditKobo: true, debitKobo: true },
      }));
      const internalRangeAggregate = internalWhere === undefined ? { _sum: {} } : row(await this.api.ledgerEntry.aggregate({
        where: { ...walletEntries, ...internalWhere, createdAt: { gte: from, lte: to } }, _sum: { creditKobo: true, debitKobo: true },
      }));
      const openingSum = row(openingAggregate._sum);
      const allSum = row(allRangeAggregate._sum);
      const externalSum = row(externalRangeAggregate._sum);
      const internalSum = row(internalRangeAggregate._sum);
      const walletOpening = BigInt(kobo(openingSum.creditKobo)) - BigInt(kobo(openingSum.debitKobo));
      const walletAllCredits = BigInt(kobo(allSum.creditKobo));
      const walletAllDebits = BigInt(kobo(allSum.debitKobo));
      const walletCredits = BigInt(kobo(externalSum.creditKobo));
      const walletDebits = BigInt(kobo(externalSum.debitKobo));
      const walletInternalCredits = BigInt(kobo(internalSum.creditKobo));
      const walletInternalDebits = BigInt(kobo(internalSum.debitKobo));
      const walletClosing = walletOpening + walletAllCredits - walletAllDebits;
      wallets.push({
        walletId: String(wallet.id), type: wallet.type as 'AVAILABLE' | 'SAVINGS',
        openingBalanceKobo: walletOpening.toString(), closingBalanceKobo: walletClosing.toString(),
        totalCreditsKobo: walletCredits.toString(), totalDebitsKobo: walletDebits.toString(),
        internalCreditsKobo: walletInternalCredits.toString(), internalDebitsKobo: walletInternalDebits.toString(),
      });
    }
    const entriesRaw = await this.api.ledgerEntry.findMany({
      where: { account: { userId, walletId: { not: null } }, ...externalWhere, createdAt: { gte: from, lte: to } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { transaction: { select: { source: true } } },
    });
    const entries: StatementEntry[] = entriesRaw.map((value) => {
      const entry = row(value);
      const source = String(row(entry.transaction).source);
      const debit = BigInt(kobo(entry.debitKobo));
      return { id: String(entry.id), transactionId: String(entry.transactionId), amountKobo: kobo(debit > 0n ? debit : entry.creditKobo),
        direction: debit > 0n ? 'DEBIT' : 'CREDIT', type: source, description: descriptionFor(source), createdAt: dateValue(entry.createdAt) };
    });
    const summary = summarizeStatementWallets(wallets);
    return { from, to, ...summary, wallets, entries };
  }
}
