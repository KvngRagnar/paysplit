export type ReportingPage<T> = { items: T[]; nextCursor: string | null };

export type TransferView = {
  id: string;
  beneficiaryName: string;
  accountLast4: string;
  amountKobo: string;
  status: string;
  failureReason: string | null;
  reference: string;
  createdAt: Date;
  updatedAt: Date;
};

export type AllocationView = {
  id: string;
  destinationType: 'BENEFICIARY' | 'SAVINGS';
  beneficiaryId: string | null;
  beneficiaryName: string | null;
  accountLast4: string | null;
  amountKobo: string;
  status: string;
  skipReason: string | null;
};

export type PayCycleView = {
  id: string;
  cycleKey: string;
  amountKobo: string;
  status: string;
  createdAt: Date;
  completedAt: Date | null;
  allocations: Array<AllocationView & { transfer: { id: string; reference: string; status: string } | null }>;
};

export type TransactionView = {
  id: string;
  amountKobo: string;
  direction: 'CREDIT' | 'DEBIT' | 'INTERNAL';
  type: string;
  description: string;
  createdAt: Date;
};

export type StatementEntry = {
  id: string;
  transactionId: string;
  amountKobo: string;
  direction: 'CREDIT' | 'DEBIT';
  type: string;
  description: string;
  createdAt: Date;
};

export type StatementView = {
  from: Date;
  to: Date;
  openingBalanceKobo: string;
  closingBalanceKobo: string;
  totalCreditsKobo: string;
  totalDebitsKobo: string;
  entries: StatementEntry[];
};

export type ReceiptView = {
  reference: string;
  amountKobo: string;
  beneficiaryName: string | null;
  accountLast4: string | null;
  status: 'pending' | 'settled' | 'reversed';
  createdAt: Date;
  updatedAt: Date;
};

export interface ReportingRepository {
  listTransfers(userId: string, options: { cursor?: string; limit: number; status?: string }): Promise<ReportingPage<TransferView>>;
  getTransfer(userId: string, id: string): Promise<TransferView | null>;
  listPayCycles(userId: string, options: { cursor?: string; limit: number }): Promise<ReportingPage<PayCycleView>>;
  getPayCycle(userId: string, id: string): Promise<PayCycleView | null>;
  listTransactions(userId: string, options: { cursor?: string; limit: number; from?: Date; to?: Date; type?: string }): Promise<ReportingPage<TransactionView>>;
  getReceipt(userId: string, id: string): Promise<ReceiptView | null>;
  getStatement(userId: string, from: Date, to: Date): Promise<StatementView>;
}
