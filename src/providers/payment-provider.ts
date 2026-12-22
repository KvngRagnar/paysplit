export type ResolveAccountInput = { accountNumber: string; bankCode: string };
export type ResolvedAccount = { accountNumber: string; accountName: string; bankId?: number };

export type CreateTransferRecipientInput = {
  name: string;
  accountNumber: string;
  bankCode: string;
  currency?: string;
  description?: string;
};
export type TransferRecipient = {
  recipientCode: string;
  name: string;
  accountNumber: string;
  bankCode: string;
  currency: string;
  sandboxOnly?: 'SANDBOX ONLY';
};

export type InitiateTransferInput = {
  amountKobo: number;
  recipientCode: string;
  reference: string;
  reason?: string;
  currency?: string;
};
export type TransferResult = {
  reference: string;
  transferCode: string;
  amountKobo: number;
  currency: string;
  status: string;
  sandboxOnly?: 'SANDBOX ONLY';
};

export class TransferNotFoundError extends Error {
  public constructor(reference: string) {
    super(`Transfer ${reference} was not found`);
    this.name = 'TransferNotFoundError';
  }
}

export class PaystackApiError extends Error {
  public constructor(
    public readonly httpStatus: number | null,
    public readonly providerMessage: string,
    public readonly notFound = false,
  ) {
    super(providerMessage);
    this.name = 'PaystackApiError';
  }
}

export type CollectionAccount = {
  accountNumber: string;
  accountName: string;
  bankName: string;
  label: 'SANDBOX ONLY';
};

export interface PaymentProvider {
  resolveAccount(input: ResolveAccountInput): Promise<ResolvedAccount>;
  createTransferRecipient(input: CreateTransferRecipientInput): Promise<TransferRecipient>;
  initiateTransfer(input: InitiateTransferInput): Promise<TransferResult>;
  verifyTransfer(reference: string): Promise<TransferResult>;
  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean;
  signSandboxWebhook(rawBody: Buffer): string;
  provisionCollectionAccount(userId: string): Promise<CollectionAccount>;
}

export class PaystackDedicatedAccountUnavailableError extends Error {
  public constructor() {
    super('Paystack dedicated virtual accounts are unavailable for this business; select COLLECTION_MODE=sandbox');
    this.name = 'PaystackDedicatedAccountUnavailableError';
  }
}
