import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { AuthError } from '../src/auth/auth-service.js';
import { registerNotificationRoutes } from '../src/notifications/notification-routes.js';
import { NotificationService, type NotificationWarning } from '../src/notifications/notification-service.js';
import type { NotificationDelivery, NotificationRecord, NotificationRepository } from '../src/notifications/notification-repository.js';
import type { Mailer } from '../src/mail/mailer.js';

const userA = '11111111-1111-4111-8111-111111111111';
const userB = '22222222-2222-4222-8222-222222222222';
const now = new Date('2026-12-22T12:00:00Z');

class MemoryNotifications implements NotificationRepository {
  rows: NotificationRecord[] = [];
  async create(userId: string, type: string, title: string, body: string): Promise<NotificationDelivery> {
    const notification = { id: `33333333-3333-4333-8333-${String(this.rows.length + 1).padStart(12, '0')}`, userId, type, title, body, readAt: null, createdAt: now };
    this.rows.push(notification);
    return { notification, email: userId === userA ? 'a@example.test' : 'b@example.test' };
  }
  async list(userId: string): Promise<NotificationRecord[]> { return this.rows.filter((item) => item.userId === userId); }
  async markRead(userId: string, id: string, readAt: Date): Promise<boolean> {
    const notification = this.rows.find((item) => item.id === id && item.userId === userId);
    if (notification === undefined) return false;
    notification.readAt = readAt;
    return true;
  }
}

const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

describe('notifications', () => {
  it('creates the in-app notification and attempts transactional email', async () => {
    const repository = new MemoryNotifications();
    const send = vi.fn<Mailer['send']>(async () => undefined);
    const service = new NotificationService(repository, { send });
    const result = await service.notify(userA, 'SPLIT_COMPLETED', 'Split completed', 'Your split completed.');
    expect(result.type).toBe('SPLIT_COMPLETED');
    expect(repository.rows).toHaveLength(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: 'a@example.test', subject: 'Split completed' }));
  });

  it('logs email delivery failure without address or message content and keeps notification created', async () => {
    const repository = new MemoryNotifications();
    const warnings: NotificationWarning[] = [];
    const send = vi.fn<Mailer['send']>(async () => { throw new Error('smtp recipient=secret@example.test token=sensitive'); });
    const service = new NotificationService(repository, { send }, { warn: (fields): void => { warnings.push(fields); } });
    await expect(service.notify(userA, 'TRANSFER_FAILED', 'Transfer failed', 'Generic transfer status.')).resolves.toMatchObject({ type: 'TRANSFER_FAILED' });
    expect(repository.rows).toHaveLength(1);
    expect(JSON.stringify(warnings)).not.toContain('secret@example.test');
    expect(JSON.stringify(warnings)).not.toContain('sensitive');
  });

  it('lists and marks read only notifications owned by the authenticated user', async () => {
    const repository = new MemoryNotifications();
    await repository.create(userA, 'KYC_RESULT', 'Verification result', 'Passed');
    await repository.create(userB, 'KYC_RESULT', 'Verification result', 'Failed');
    const service = new NotificationService(repository, { send: async (): Promise<void> => undefined });
    const app = buildApp(); apps.push(app);
    registerNotificationRoutes(app, service, { authenticate: async (header) => {
      if (header === 'Bearer token') return { id: userA, email: 'a@example.test', passwordHash: '', emailVerifiedAt: null, status: 'ACTIVE', kycTier: 0 };
      throw new AuthError(401, 'UNAUTHORIZED', 'Authentication is required');
    } });
    const list = await app.inject({ method: 'GET', url: '/notifications', headers: { authorization: 'Bearer token' } });
    expect(list.statusCode).toBe(200);
    expect(list.json().notifications).toHaveLength(1);
    expect((await app.inject({ method: 'POST', url: '/notifications/33333333-3333-4333-8333-000000000002/read', headers: { authorization: 'Bearer token' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/notifications/33333333-3333-4333-8333-000000000001/read', headers: { authorization: 'Bearer token' } })).statusCode).toBe(200);
  });
});
