import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createPaymentProvider, PaystackProvider } from '../src/providers/paystack-provider.js';
import { PaystackApiError, PaystackDedicatedAccountUnavailableError } from '../src/providers/payment-provider.js';

const TEST_KEY = '<PAYSTACK_SECRET_KEY>';

const responseWith = (data: unknown, status = 200): Response => new Response(
  JSON.stringify({ status: status < 400, data }),
  { status, headers: { 'content-type': 'application/json' } },
);

const fetchReturning = (data: unknown): ReturnType<typeof vi.fn<typeof fetch>> =>
  vi.fn<typeof fetch>(async () => responseWith(data));

describe('PaystackProvider API methods', () => {
  it('resolves a bank account through GET /bank/resolve', async () => {
    const fetchMock = fetchReturning({ account_number: '0001234567', account_name: 'Test Person', bank_id: 9 });
    const provider = new PaystackProvider(TEST_KEY, 'sandbox', fetchMock);

    await expect(provider.resolveAccount({ accountNumber: '0001234567', bankCode: '058' })).resolves.toEqual({
      accountNumber: '0001234567', accountName: 'Test Person', bankId: 9,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.paystack.co/bank/resolve?account_number=0001234567&bank_code=058',
      expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ Authorization: `Bearer ${TEST_KEY}` }) }),
    );
  });

  it('creates a NUBAN transfer recipient through POST /transferrecipient', async () => {
    const fetchMock = fetchReturning({
      recipient_code: 'RCP_test', name: 'Test Person', currency: 'NGN',
      details: { account_number: '0001234567', bank_code: '058' },
    });
    const provider = new PaystackProvider(TEST_KEY, 'sandbox', fetchMock);

    await expect(provider.createTransferRecipient({
      name: 'Test Person', accountNumber: '0001234567', bankCode: '058',
    })).resolves.toEqual({
      recipientCode: 'RCP_test', name: 'Test Person', accountNumber: '0001234567', bankCode: '058', currency: 'NGN',
    });
    expect(fetchMock).toHaveBeenCalledWith('https://api.paystack.co/transferrecipient', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ type: 'nuban', name: 'Test Person', account_number: '0001234567', bank_code: '058', currency: 'NGN' }),
    }));
  });

  it('initiates a transfer with the caller supplied stable reference', async () => {
    const fetchMock = fetchReturning({
      reference: 'paysplit_transfer_0001', transfer_code: 'TRF_test', amount: 12_345, currency: 'NGN', status: 'pending',
    });
    const provider = new PaystackProvider(TEST_KEY, 'sandbox', fetchMock);

    await expect(provider.initiateTransfer({
      amountKobo: 12_345, recipientCode: 'RCP_test', reference: 'paysplit_transfer_0001',
    })).resolves.toEqual({
      reference: 'paysplit_transfer_0001', transferCode: 'TRF_test', amountKobo: 12_345, currency: 'NGN', status: 'pending',
    });
    expect(fetchMock).toHaveBeenCalledWith('https://api.paystack.co/transfer', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        source: 'balance', amount: 12_345, recipient: 'RCP_test', reference: 'paysplit_transfer_0001', currency: 'NGN',
      }),
    }));
  });

  it('verifies a transfer with GET /transfer/verify/:reference', async () => {
    const fetchMock = fetchReturning({
      reference: 'paysplit_transfer_0001', transfer_code: 'TRF_test', amount: 12_345, currency: 'NGN', status: 'success',
    });
    const provider = new PaystackProvider(TEST_KEY, 'sandbox', fetchMock);
    await expect(provider.verifyTransfer('paysplit_transfer_0001')).resolves.toMatchObject({ status: 'success' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.paystack.co/transfer/verify/paysplit_transfer_0001',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('marks a Paystack not-found response so retry logic can safely re-initiate', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ status: false, message: 'Transfer not found' }), { status: 404, headers: { 'content-type': 'application/json' } },
    ));
    const provider = new PaystackProvider(TEST_KEY, 'sandbox', fetchMock);
    await expect(provider.verifyTransfer('paysplit_transfer_0001')).rejects.toMatchObject({
      name: 'PaystackApiError', httpStatus: 404, notFound: true, providerMessage: 'Transfer not found',
    });
  });

  it('uses sandbox collection numbers without calling Paystack and refuses DVA mode', async () => {
    const fetchMock = fetchReturning({});
    const sandboxProvider = new PaystackProvider(TEST_KEY, 'sandbox', fetchMock);
    const first = await sandboxProvider.provisionCollectionAccount('user-123');
    const second = await sandboxProvider.provisionCollectionAccount('user-123');
    const otherUser = await sandboxProvider.provisionCollectionAccount('user-456');
    expect(first).toEqual(second);
    expect(otherUser.accountNumber).not.toBe(first.accountNumber);
    expect(first.accountNumber).toMatch(/^9\d{9}$/);
    expect(first.label).toBe('SANDBOX ONLY');
    expect(fetchMock).not.toHaveBeenCalled();

    const unavailableProvider = new PaystackProvider(TEST_KEY, 'paystack_dva', fetchMock);
    await expect(unavailableProvider.provisionCollectionAccount('user-123')).rejects.toBeInstanceOf(
      PaystackDedicatedAccountUnavailableError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps real Paystack account resolve while routing sandbox payouts without Paystack calls', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => responseWith({ account_number: '0001234567', account_name: 'Test Person' }));
    const routedProvider = createPaymentProvider({ PAYSTACK_SECRET_KEY: TEST_KEY, COLLECTION_MODE: 'sandbox', PAYOUT_MODE: 'sandbox' }, fetchMock);
    await expect(routedProvider.resolveAccount({ accountNumber: '0001234567', bankCode: '058' })).resolves.toMatchObject({ accountName: 'Test Person' });
    const recipient = await routedProvider.createTransferRecipient({ name: 'Test Person', accountNumber: '0001234567', bankCode: '058' });
    expect(recipient.recipientCode).toMatch(/^SANDBOX_RCP_/);
    expect(recipient.sandboxOnly).toBe('SANDBOX ONLY');
    const transfer = await routedProvider.initiateTransfer({ amountKobo: 100, recipientCode: recipient.recipientCode, reference: 'paysplit_transfer_0001' });
    expect(transfer.transferCode).toMatch(/^SANDBOX_TR_/);
    expect(transfer.sandboxOnly).toBe('SANDBOX ONLY');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not include response bodies or authorization material in API errors', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ status: false, message: TEST_KEY }), { status: 403, headers: { 'content-type': 'application/json' } },
    ));
    const provider = new PaystackProvider(TEST_KEY, 'sandbox', fetchMock);
    await expect(provider.resolveAccount({ accountNumber: '0001234567', bankCode: '058' })).rejects.toMatchObject({
      name: 'PaystackApiError', httpStatus: 403, providerMessage: '[REDACTED]',
    });
    await expect(provider.verifyTransfer('paysplit_transfer_0001')).rejects.toBeInstanceOf(PaystackApiError);
  });
});

describe('Paystack webhook signatures', () => {
  const rawBody = Buffer.from('{"event":"transfer.success","data":{"reference":"test-reference"}}');
  const sign = (body: Buffer): string => createHmac('sha512', TEST_KEY).update(body).digest('hex');
  const provider = new PaystackProvider(TEST_KEY);

  it('accepts a valid x-paystack-signature', () => {
    expect(provider.verifyWebhookSignature(rawBody, sign(rawBody))).toBe(true);
  });

  it('rejects an invalid signature', () => {
    expect(provider.verifyWebhookSignature(rawBody, 'f'.repeat(128))).toBe(false);
  });

  it('rejects a valid signature if the raw body was tampered with', () => {
    expect(provider.verifyWebhookSignature(Buffer.from(`${rawBody.toString()} `), sign(rawBody))).toBe(false);
  });

  it('rejects a signature with the wrong length', () => {
    expect(provider.verifyWebhookSignature(rawBody, 'aabb')).toBe(false);
  });
});
