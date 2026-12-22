import { createHash } from 'node:crypto';
import { TransferNotFoundError, type CreateTransferRecipientInput, type InitiateTransferInput, type TransferRecipient, type TransferResult } from './payment-provider.js';

export type SandboxPayoutLogFields = {
  sandboxOnly: 'SANDBOX ONLY';
  step: 'recipient' | 'transfer' | 'verify';
  reference?: string;
};
export interface SandboxPayoutLogger { info(fields: SandboxPayoutLogFields, message: string): void; }

const hash = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 20);

export class SandboxPayoutProvider {
  private readonly transfers = new Map<string, TransferResult>();

  public constructor(private readonly logger: SandboxPayoutLogger = { info: () => undefined }) {}

  public async createTransferRecipient(input: CreateTransferRecipientInput): Promise<TransferRecipient> {
    const recipientCode = `SANDBOX_RCP_${hash(`${input.name}\u0000${input.accountNumber}\u0000${input.bankCode}\u0000NGN`)}`;
    this.logger.info({ sandboxOnly: 'SANDBOX ONLY', step: 'recipient' }, 'SANDBOX ONLY recipient created');
    return {
      recipientCode,
      name: input.name,
      accountNumber: input.accountNumber,
      bankCode: input.bankCode,
      currency: input.currency ?? 'NGN',
      sandboxOnly: 'SANDBOX ONLY',
    };
  }

  public async initiateTransfer(input: InitiateTransferInput): Promise<TransferResult> {
    const existing = this.transfers.get(input.reference);
    if (existing !== undefined) return { ...existing };
    const result: TransferResult = {
      reference: input.reference,
      transferCode: `SANDBOX_TR_${hash(input.reference)}`,
      amountKobo: input.amountKobo,
      currency: input.currency ?? 'NGN',
      status: 'pending',
      sandboxOnly: 'SANDBOX ONLY',
    };
    this.transfers.set(input.reference, result);
    this.logger.info({ sandboxOnly: 'SANDBOX ONLY', step: 'transfer', reference: input.reference }, 'SANDBOX ONLY transfer accepted');
    return { ...result };
  }

  public async verifyTransfer(reference: string): Promise<TransferResult> {
    this.logger.info({ sandboxOnly: 'SANDBOX ONLY', step: 'verify', reference }, 'SANDBOX ONLY transfer verification');
    const transfer = this.transfers.get(reference);
    if (transfer === undefined) throw new TransferNotFoundError(reference);
    return { ...transfer };
  }
}
