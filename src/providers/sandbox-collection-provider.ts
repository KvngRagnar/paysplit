import { createHash } from 'node:crypto';
import type { CollectionAccount } from './payment-provider.js';

/** Deterministic sandbox-only collection numbers; they cannot receive real funds. */
export class SandboxCollectionProvider {
  private readonly issued = new Map<string, CollectionAccount>();
  private readonly ownersByNumber = new Map<string, string>();

  public async provisionCollectionAccount(userId: string): Promise<CollectionAccount> {
    if (userId.trim().length === 0) throw new Error('userId is required');
    const existing = this.issued.get(userId);
    if (existing !== undefined) return existing;

    let salt = 0;
    let accountNumber: string;
    do {
      const digest = createHash('sha256').update(`paysplit-sandbox:${userId}:${salt}`).digest();
      accountNumber = `9${(digest.readUInt32BE(0) % 1_000_000_000).toString().padStart(9, '0')}`;
      salt += 1;
    } while (this.ownersByNumber.has(accountNumber) && this.ownersByNumber.get(accountNumber) !== userId);
    const account: CollectionAccount = {
      accountNumber,
      accountName: 'PaySplit Sandbox Collection',
      bankName: 'PaySplit Sandbox Bank',
      label: 'SANDBOX ONLY',
    };
    this.issued.set(userId, account);
    this.ownersByNumber.set(accountNumber, userId);
    return account;
  }
}
