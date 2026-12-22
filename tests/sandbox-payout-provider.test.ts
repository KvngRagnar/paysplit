import { describe, expect, it, vi } from 'vitest';
import { SandboxPayoutProvider } from '../src/providers/sandbox-payout-provider.js';

describe('SandboxPayoutProvider', () => {
  it('creates a stable sandbox recipient and initiates a transfer idempotently by reference', async () => {
    const logger = { info: vi.fn() };
    const provider = new SandboxPayoutProvider(logger);
    const recipientInput = { name: 'Demo Beneficiary', accountNumber: '0000000000', bankCode: '001' };
    const firstRecipient = await provider.createTransferRecipient(recipientInput);
    const secondRecipient = await provider.createTransferRecipient(recipientInput);
    expect(firstRecipient.recipientCode).toMatch(/^SANDBOX_RCP_[a-f0-9]{20}$/);
    expect(secondRecipient.recipientCode).toBe(firstRecipient.recipientCode);
    expect(firstRecipient.sandboxOnly).toBe('SANDBOX ONLY');

    const transferInput = { amountKobo: 10_000, recipientCode: firstRecipient.recipientCode, reference: 'paysplit_transfer_0001' };
    const firstTransfer = await provider.initiateTransfer(transferInput);
    const secondTransfer = await provider.initiateTransfer(transferInput);
    expect(secondTransfer).toEqual(firstTransfer);
    expect(firstTransfer.transferCode).toMatch(/^SANDBOX_TR_[a-f0-9]{20}$/);
    expect(firstTransfer.sandboxOnly).toBe('SANDBOX ONLY');
    await expect(provider.verifyTransfer(transferInput.reference)).resolves.toEqual(firstTransfer);
    expect(logger.info).toHaveBeenCalled();
    for (const [fields, message] of logger.info.mock.calls) {
      expect(fields.sandboxOnly).toBe('SANDBOX ONLY');
      expect(message).toContain('SANDBOX ONLY');
    }
  });
});
