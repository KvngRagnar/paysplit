import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { NotificationDelivery, NotificationRecord, NotificationRepository } from './notification-repository.js';

type Delegate = {
  create(args: { data: Record<string, unknown> }): Promise<unknown>;
  findMany(args: Record<string, unknown>): Promise<unknown[]>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
};
type Api = {
  notification: Delegate;
  user: { findUnique(args: Record<string, unknown>): Promise<unknown | null> };
};
type Row = Record<string, unknown>;
const api = (client: PrismaClient): Api => client as unknown as Api;
const row = (value: unknown): Row => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('Invalid notification row');
  return value as Row;
};
const record = (value: unknown): NotificationRecord => {
  const item = row(value);
  return {
    id: String(item.id), userId: String(item.userId), type: String(item.type), title: String(item.title), body: String(item.body),
    readAt: item.readAt instanceof Date ? item.readAt : null, createdAt: item.createdAt instanceof Date ? item.createdAt : new Date(String(item.createdAt)),
  };
};

export class PrismaNotificationRepository implements NotificationRepository {
  private readonly prisma: Api;
  public constructor(client: PrismaClient) { this.prisma = api(client); }

  public async create(userId: string, type: string, title: string, body: string): Promise<NotificationDelivery> {
    const userValue = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (userValue === null) throw new Error('Notification user not found');
    const email = String(row(userValue).email);
    const notification = record(await this.prisma.notification.create({
      data: { id: randomUUID(), userId, type, title, body },
    }));
    return { notification, email };
  }

  public async list(userId: string): Promise<NotificationRecord[]> {
    const values = await this.prisma.notification.findMany({ where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100 });
    return values.map(record);
  }

  public async markRead(userId: string, id: string, readAt: Date): Promise<boolean> {
    const result = await this.prisma.notification.updateMany({ where: { id, userId, readAt: null }, data: { readAt } });
    if (result.count > 0) return true;
    const existing = await this.prisma.notification.findMany({ where: { id, userId }, take: 1 });
    return existing.length > 0;
  }
}
