export type BeneficiaryRecord = {
  id: string;
  userId: string;
  name: string;
  bankCode: string;
  accountLast4: string;
  accountNumber: string;
  accountName: string;
  paystackRecipientCode: string | null;
  verifiedAt: Date | null;
  createdAt: Date;
  deletedAt: Date | null;
};

export type BeneficiaryWrite = {
  name: string;
  bankCode: string;
  accountLast4: string;
  accountNumber: string;
  accountName: string;
  verifiedAt: Date | null;
};

export type SplitRuleRecord = {
  id: string;
  userId: string;
  destinationType: 'BENEFICIARY' | 'SAVINGS';
  beneficiaryId: string | null;
  kind: 'FIXED' | 'PERCENTAGE';
  amount: bigint;
  priority: number;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type SplitRuleWrite = Omit<SplitRuleRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>;

export type WalletBalanceRecord = {
  id: string;
  type: 'AVAILABLE' | 'SAVINGS';
  currency: string;
  balanceKobo: string;
};

export type PayCycleSettingRecord = {
  id: string;
  userId: string;
  dayOfMonth: number;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type CollectionAccountRecord = {
  id: string;
  userId: string;
  provider: string;
  accountNumber: string;
  bankName: string;
  label: string;
  mode: string;
  createdAt: Date;
};

export type CollectionAccountWrite = Omit<CollectionAccountRecord, 'id' | 'userId' | 'createdAt'>;

export class CoreRepositoryError extends Error {
  public constructor(public readonly code: 'BENEFICIARY_NOT_FOUND' | 'PERCENTAGE_LIMIT') {
    super(code);
    this.name = 'CoreRepositoryError';
  }
}

export interface CoreRepository {
  listBeneficiaries(userId: string): Promise<BeneficiaryRecord[]>;
  findBeneficiary(userId: string, id: string): Promise<BeneficiaryRecord | null>;
  createBeneficiary(userId: string, input: BeneficiaryWrite): Promise<BeneficiaryRecord>;
  updateBeneficiary(userId: string, id: string, input: BeneficiaryWrite): Promise<BeneficiaryRecord | null>;
  softDeleteBeneficiary(userId: string, id: string, deletedAt: Date): Promise<boolean>;
  listSplitRules(userId: string): Promise<SplitRuleRecord[]>;
  findSplitRule(userId: string, id: string): Promise<SplitRuleRecord | null>;
  saveSplitRule(userId: string, input: SplitRuleWrite, id?: string): Promise<SplitRuleRecord | null>;
  deleteSplitRule(userId: string, id: string): Promise<boolean>;
  listWalletBalances(userId: string): Promise<WalletBalanceRecord[]>;
  getPayCycleSetting(userId: string): Promise<PayCycleSettingRecord | null>;
  putPayCycleSetting(userId: string, dayOfMonth: number, enabled: boolean): Promise<PayCycleSettingRecord>;
  getCollectionAccount(userId: string): Promise<CollectionAccountRecord | null>;
  createCollectionAccountIfMissing(userId: string, input: CollectionAccountWrite): Promise<CollectionAccountRecord>;
}
