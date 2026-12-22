import type { PaymentProvider } from '../providers/payment-provider.js';
import { SandboxCollectionProvider } from '../providers/sandbox-collection-provider.js';
import {
  CoreRepositoryError,
  type BeneficiaryRecord,
  type BeneficiaryWrite,
  type CollectionAccountRecord,
  type CoreRepository,
  type PayCycleSettingRecord,
  type SplitRuleRecord,
  type SplitRuleWrite,
  type WalletBalanceRecord,
} from './core-repository.js';

export class CoreServiceError extends Error {
  public constructor(public readonly statusCode: number, public readonly code: string, message: string) {
    super(message);
    this.name = 'CoreServiceError';
  }
}

export type NewBeneficiaryInput = { name: string; bankCode: string; accountNumber: string };
export type UpdateBeneficiaryInput = { name?: string | undefined; bankCode?: string | undefined; accountNumber?: string | undefined };
export type NewSplitRuleInput = {
  destinationType: 'BENEFICIARY' | 'SAVINGS';
  beneficiaryId?: string | undefined;
  kind: 'FIXED' | 'PERCENTAGE';
  amount: number;
  priority: number;
  active: boolean;
};
export type UpdateSplitRuleInput = {
  destinationType?: 'BENEFICIARY' | 'SAVINGS' | undefined;
  beneficiaryId?: string | undefined;
  kind?: 'FIXED' | 'PERCENTAGE' | undefined;
  amount?: number | undefined;
  priority?: number | undefined;
  active?: boolean | undefined;
};

export class CoreService {
  public constructor(
    private readonly repository: CoreRepository,
    private readonly paymentProvider: Pick<PaymentProvider, 'resolveAccount'>,
    private readonly collectionProvider: SandboxCollectionProvider = new SandboxCollectionProvider(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  public listBeneficiaries(userId: string): Promise<BeneficiaryRecord[]> {
    return this.repository.listBeneficiaries(userId);
  }

  public async createBeneficiary(userId: string, input: NewBeneficiaryInput): Promise<BeneficiaryRecord> {
    const resolved = await this.resolveAccount(input.accountNumber, input.bankCode);
    const write: BeneficiaryWrite = {
      name: input.name,
      bankCode: input.bankCode,
      accountLast4: resolved.accountNumber.slice(-4),
      accountNumber: resolved.accountNumber,
      accountName: resolved.accountName,
      verifiedAt: this.now(),
    };
    return this.repository.createBeneficiary(userId, write);
  }

  public async updateBeneficiary(userId: string, id: string, input: UpdateBeneficiaryInput): Promise<BeneficiaryRecord> {
    const existing = await this.repository.findBeneficiary(userId, id);
    if (existing === null) throw this.notFound('BENEFICIARY_NOT_FOUND', 'Beneficiary not found');
    const name = input.name ?? existing.name;
    const bankCode = input.bankCode ?? existing.bankCode;
    let resolvedData: Pick<BeneficiaryWrite, 'accountLast4' | 'accountNumber' | 'accountName' | 'verifiedAt'> = {
      accountLast4: existing.accountLast4,
      accountNumber: existing.accountNumber,
      accountName: existing.accountName,
      verifiedAt: existing.verifiedAt,
    };
    if (input.accountNumber !== undefined || input.bankCode !== undefined) {
      const resolved = await this.resolveAccount(input.accountNumber ?? existing.accountNumber, bankCode);
      resolvedData = {
        accountLast4: resolved.accountNumber.slice(-4),
        accountNumber: resolved.accountNumber,
        accountName: resolved.accountName,
        verifiedAt: this.now(),
      };
    }
    const updated = await this.repository.updateBeneficiary(userId, id, { name, bankCode, ...resolvedData });
    if (updated === null) throw this.notFound('BENEFICIARY_NOT_FOUND', 'Beneficiary not found');
    return updated;
  }

  public async deleteBeneficiary(userId: string, id: string): Promise<void> {
    const deleted = await this.repository.softDeleteBeneficiary(userId, id, this.now());
    if (!deleted) throw this.notFound('BENEFICIARY_NOT_FOUND', 'Beneficiary not found');
  }

  public listSplitRules(userId: string): Promise<SplitRuleRecord[]> {
    return this.repository.listSplitRules(userId);
  }

  public async createSplitRule(userId: string, input: NewSplitRuleInput): Promise<SplitRuleRecord> {
    const write = await this.buildSplitRuleWrite(userId, input);
    return this.saveSplitRule(userId, write);
  }

  public async updateSplitRule(userId: string, id: string, input: UpdateSplitRuleInput): Promise<SplitRuleRecord> {
    const existing = await this.repository.findSplitRule(userId, id);
    if (existing === null) throw this.notFound('SPLIT_RULE_NOT_FOUND', 'Split rule not found');
    const destinationType = input.destinationType ?? existing.destinationType;
    const beneficiaryId = input.beneficiaryId
      ?? (destinationType === existing.destinationType ? existing.beneficiaryId ?? undefined : undefined);
    const merged: NewSplitRuleInput = {
      destinationType,
      ...(beneficiaryId === undefined ? {} : { beneficiaryId }),
      kind: input.kind ?? existing.kind,
      amount: input.amount ?? Number(existing.amount),
      priority: input.priority ?? existing.priority,
      active: input.active ?? existing.active,
    };
    const write = await this.buildSplitRuleWrite(userId, merged);
    const updated = await this.saveSplitRule(userId, write, id);
    if (updated === null) throw this.notFound('SPLIT_RULE_NOT_FOUND', 'Split rule not found');
    return updated;
  }

  public async deleteSplitRule(userId: string, id: string): Promise<void> {
    if (!await this.repository.deleteSplitRule(userId, id)) {
      throw this.notFound('SPLIT_RULE_NOT_FOUND', 'Split rule not found');
    }
  }

  public listWalletBalances(userId: string): Promise<WalletBalanceRecord[]> {
    return this.repository.listWalletBalances(userId);
  }

  public getPayCycleSetting(userId: string): Promise<PayCycleSettingRecord | null> {
    return this.repository.getPayCycleSetting(userId);
  }

  public putPayCycleSetting(userId: string, dayOfMonth: number, enabled: boolean): Promise<PayCycleSettingRecord> {
    return this.repository.putPayCycleSetting(userId, dayOfMonth, enabled);
  }

  public getCollectionAccount(userId: string): Promise<CollectionAccountRecord | null> {
    return this.repository.getCollectionAccount(userId);
  }

  public async provisionCollectionAccount(userId: string): Promise<CollectionAccountRecord> {
    const existing = await this.repository.getCollectionAccount(userId);
    if (existing !== null) return existing;
    const sandbox = await this.collectionProvider.provisionCollectionAccount(userId);
    return this.repository.createCollectionAccountIfMissing(userId, {
      provider: 'SANDBOX',
      accountNumber: sandbox.accountNumber,
      bankName: sandbox.bankName,
      label: sandbox.label,
      mode: 'SANDBOX',
    });
  }

  private async buildSplitRuleWrite(
    userId: string,
    input: NewSplitRuleInput,
  ): Promise<SplitRuleWrite> {
    if (!Number.isSafeInteger(input.amount)) throw new CoreServiceError(400, 'INVALID_AMOUNT', 'Amount must be an integer');
    if (input.kind === 'FIXED' && input.amount <= 0) {
      throw new CoreServiceError(400, 'INVALID_AMOUNT', 'Fixed amount must be greater than zero');
    }
    if (input.kind === 'PERCENTAGE' && (input.amount < 1 || input.amount > 10_000)) {
      throw new CoreServiceError(400, 'INVALID_PERCENTAGE', 'Percentage must be between 1 and 10000 basis points');
    }
    if (input.destinationType === 'BENEFICIARY') {
      if (input.beneficiaryId === undefined) {
        throw new CoreServiceError(400, 'INVALID_DESTINATION', 'Beneficiary destination requires beneficiaryId');
      }
      if (await this.repository.findBeneficiary(userId, input.beneficiaryId) === null) {
        throw this.notFound('BENEFICIARY_NOT_FOUND', 'Beneficiary not found');
      }
    } else if (input.beneficiaryId !== undefined) {
      throw new CoreServiceError(400, 'INVALID_DESTINATION', 'Savings destination cannot include beneficiaryId');
    }
    return {
      destinationType: input.destinationType,
      beneficiaryId: input.destinationType === 'BENEFICIARY' ? input.beneficiaryId! : null,
      kind: input.kind,
      amount: BigInt(input.amount),
      priority: input.priority,
      active: input.active,
    };
  }

  private async saveSplitRule(userId: string, write: SplitRuleWrite, id?: string): Promise<SplitRuleRecord> {
    try {
      const saved = await this.repository.saveSplitRule(userId, write, id);
      if (saved === null) throw new Error('Split rule insert returned no row');
      return saved;
    } catch (error) {
      if (error instanceof CoreRepositoryError && error.code === 'PERCENTAGE_LIMIT') {
        throw new CoreServiceError(400, 'PERCENTAGE_LIMIT', 'Active percentage split rules cannot exceed 10000 basis points');
      }
      if (error instanceof CoreRepositoryError && error.code === 'BENEFICIARY_NOT_FOUND') {
        throw this.notFound('BENEFICIARY_NOT_FOUND', 'Beneficiary not found');
      }
      throw error;
    }
  }

  private async resolveAccount(accountNumber: string, bankCode: string): Promise<{ accountNumber: string; accountName: string }> {
    try {
      const result = await this.paymentProvider.resolveAccount({ accountNumber, bankCode });
      if (result.accountNumber.length === 0 || result.accountName.trim().length === 0) throw new Error('Unresolved account');
      return { accountNumber: result.accountNumber, accountName: result.accountName };
    } catch {
      throw new CoreServiceError(422, 'ACCOUNT_RESOLUTION_FAILED', 'Beneficiary bank account could not be verified');
    }
  }

  private notFound(code: string, message: string): CoreServiceError {
    return new CoreServiceError(404, code, message);
  }
}
