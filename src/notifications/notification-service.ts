import type { Mailer } from '../mail/mailer.js';
import type { NotificationRecord, NotificationRepository } from './notification-repository.js';

export type NotificationType = 'SPLIT_COMPLETED' | 'TRANSFER_FAILED' | 'KYC_RESULT';
export type NotificationWarning = { type: NotificationType; errorName: string };
export interface NotificationLogger { warn(fields: NotificationWarning, message: string): void; }

export class NotificationService {
  public constructor(
    private readonly repository: NotificationRepository,
    private readonly mailer: Mailer,
    private readonly logger: NotificationLogger = { warn: () => undefined },
  ) {}

  public async notify(userId: string, type: NotificationType, title: string, body: string): Promise<NotificationRecord> {
    const delivery = await this.repository.create(userId, type, title, body);
    try {
      await this.mailer.send({ to: delivery.email, subject: title, text: body, html: `<p>${escapeHtml(body)}</p>` });
    } catch (error) {
      this.logger.warn({ type, errorName: error instanceof Error ? error.name : typeof error }, 'Transactional email delivery failed');
    }
    return delivery.notification;
  }

  public list(userId: string): Promise<NotificationRecord[]> { return this.repository.list(userId); }

  public markRead(userId: string, id: string): Promise<boolean> {
    return this.repository.markRead(userId, id, new Date());
  }
}

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');
