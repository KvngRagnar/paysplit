import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AppConfig } from '../config.js';
import {
  PaystackDedicatedAccountUnavailableError,
  type CollectionAccount,
  type CreateTransferRecipientInput,
  type InitiateTransferInput,
  type PaymentProvider,
  PaystackApiError,
  type ResolvedAccount,
  type TransferRecipient,
  type TransferResult,
} from './payment-provider.js';
import { SandboxCollectionProvider } from './sandbox-collection-provider.js';
import { SandboxPayoutProvider } from './sandbox-payout-provider.js';

const PAYSTACK_BASE_URL = 'https://api.paystack.co';

type PaystackEnvelope<T> = { status: boolean; data?: T; message?: string };
type ResolveData = { account_number: string; account_name: string; bank_id?: number };
type RecipientData = {
  recipient_code: string;
  name: string;
  currency: string;
  details: { account_number: string; bank_code: string };
};
type TransferData = {
  reference: string;
  transfer_code: string;
  amount: number;
  currency: string;
  status: string;
};

const normalizeTransfer = (data: TransferData): TransferResult => ({
  reference: data.reference,
  transferCode: data.transfer_code,
  amountKobo: data.amount,
  currency: data.currency,
  status: data.status,
});

export class PaystackProvider implements PaymentProvider {
  private readonly sandboxCollectionProvider: SandboxCollectionProvider;

  public constructor(
    private readonly secretKey: string,
    private readonly collectionMode: AppConfig['COLLECTION_MODE'] = 'sandbox',
    private readonly fetchImpl: typeof fetch = fetch,
    sandboxCollectionProvider = new SandboxCollectionProvider(),
  ) {
    this.sandboxCollectionProvider = sandboxCollectionProvider;
  }

  public async resolveAccount(input: { accountNumber: string; bankCode: string }): Promise<ResolvedAccount> {
    const query = new URLSearchParams({ account_number: input.accountNumber, bank_code: input.bankCode });
    const data = await this.request<ResolveData>(`/bank/resolve?${query.toString()}`, { method: 'GET' });
    return {
      accountNumber: data.account_number,
      accountName: data.account_name,
      ...(data.bank_id === undefined ? {} : { bankId: data.bank_id }),
    };
  }

  public async createTransferRecipient(input: CreateTransferRecipientInput): Promise<TransferRecipient> {
    const data = await this.request<RecipientData>('/transferrecipient', {
      method: 'POST',
      body: JSON.stringify({
        type: 'nuban',
        name: input.name,
        account_number: input.accountNumber,
        bank_code: input.bankCode,
        currency: input.currency ?? 'NGN',
        ...(input.description === undefined ? {} : { description: input.description }),
      }),
    });
    return {
      recipientCode: data.recipient_code,
      name: data.name,
      accountNumber: data.details.account_number,
      bankCode: data.details.bank_code,
      currency: data.currency,
    };
  }

  public async initiateTransfer(input: InitiateTransferInput): Promise<TransferResult> {
    this.validateTransfer(input);
    const data = await this.request<TransferData>('/transfer', {
      method: 'POST',
      body: JSON.stringify({
        source: 'balance',
        amount: input.amountKobo,
        recipient: input.recipientCode,
        reference: input.reference,
        currency: input.currency ?? 'NGN',
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      }),
    });
    return normalizeTransfer(data);
  }

  public async verifyTransfer(reference: string): Promise<TransferResult> {
    if (!this.isValidReference(reference)) throw new Error('Transfer reference is invalid');
    const data = await this.request<TransferData>(`/transfer/verify/${encodeURIComponent(reference)}`, { method: 'GET' });
    return normalizeTransfer(data);
  }

  public verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    if (!/^[0-9a-fA-F]{128}$/.test(signature)) return false;
    const expected = createHmac('sha512', this.secretKey).update(rawBody).digest();
    const received = Buffer.from(signature, 'hex');
    return expected.length === received.length && timingSafeEqual(expected, received);
  }

  public signSandboxWebhook(rawBody: Buffer): string {
    return createHmac('sha512', this.secretKey).update(rawBody).digest('hex');
  }

  public async provisionCollectionAccount(userId: string): Promise<CollectionAccount> {
    if (this.collectionMode === 'paystack_dva') throw new PaystackDedicatedAccountUnavailableError();
    return this.sandboxCollectionProvider.provisionCollectionAccount(userId);
  }

  private validateTransfer(input: InitiateTransferInput): void {
    if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0) {
      throw new Error('Transfer amount must be a positive integer number of kobo');
    }
    if (!this.isValidReference(input.reference)) throw new Error('Transfer reference is invalid');
    if (input.recipientCode.trim().length === 0) throw new Error('Transfer recipient code is required');
  }

  private isValidReference(reference: string): boolean {
    return reference.length >= 16 && reference.length <= 50 && /^[a-z0-9_-]+$/.test(reference);
  }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${PAYSTACK_BASE_URL}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          'Content-Type': 'application/json',
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new Error('Paystack API request failed before receiving a response');
    }

    let envelope: PaystackEnvelope<T>;
    try {
      envelope = await response.json() as PaystackEnvelope<T>;
    } catch {
      throw new PaystackApiError(response.status, 'Paystack returned an invalid response', response.status === 404);
    }
    if (!response.ok || !envelope.status || envelope.data === undefined) {
      const rawProviderMessage = typeof envelope.message === 'string' && envelope.message.length > 0
        ? envelope.message
        : 'Paystack request was not successful';
      const providerMessage = rawProviderMessage.replaceAll(this.secretKey, '[REDACTED]');
      throw new PaystackApiError(response.status, providerMessage, response.status === 404 || /not found/i.test(providerMessage));
    }
    return envelope.data;
  }
}

type TransferProvider = Pick<PaymentProvider, 'createTransferRecipient' | 'initiateTransfer' | 'verifyTransfer'>;

class PaymentProviderWithSandboxPayout implements PaymentProvider {
  public constructor(private readonly paystack: PaystackProvider, private readonly payout: TransferProvider) {}
  public resolveAccount(input: Parameters<PaymentProvider['resolveAccount']>[0]): ReturnType<PaymentProvider['resolveAccount']> { return this.paystack.resolveAccount(input); }
  public createTransferRecipient(input: Parameters<PaymentProvider['createTransferRecipient']>[0]): ReturnType<PaymentProvider['createTransferRecipient']> { return this.payout.createTransferRecipient(input); }
  public initiateTransfer(input: Parameters<PaymentProvider['initiateTransfer']>[0]): ReturnType<PaymentProvider['initiateTransfer']> { return this.payout.initiateTransfer(input); }
  public verifyTransfer(reference: string): ReturnType<PaymentProvider['verifyTransfer']> { return this.payout.verifyTransfer(reference); }
  public verifyWebhookSignature(rawBody: Buffer, signature: string): boolean { return this.paystack.verifyWebhookSignature(rawBody, signature); }
  public signSandboxWebhook(rawBody: Buffer): string { return this.paystack.signSandboxWebhook(rawBody); }
  public provisionCollectionAccount(userId: string): ReturnType<PaymentProvider['provisionCollectionAccount']> { return this.paystack.provisionCollectionAccount(userId); }
}

export const createPaymentProvider = (
  config: Pick<AppConfig, 'PAYSTACK_SECRET_KEY' | 'COLLECTION_MODE' | 'PAYOUT_MODE'>,
  fetchImpl: typeof fetch = fetch,
): PaymentProvider => {
  const paystack = new PaystackProvider(config.PAYSTACK_SECRET_KEY, config.COLLECTION_MODE, fetchImpl);
  return config.PAYOUT_MODE === 'sandbox' ? new PaymentProviderWithSandboxPayout(paystack, new SandboxPayoutProvider()) : paystack;
};
