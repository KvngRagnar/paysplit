export type NotificationRecord = {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  readAt: Date | null;
  createdAt: Date;
};

export type NotificationDelivery = { notification: NotificationRecord; email: string };

export interface NotificationRepository {
  create(userId: string, type: string, title: string, body: string): Promise<NotificationDelivery>;
  list(userId: string): Promise<NotificationRecord[]>;
  markRead(userId: string, id: string, readAt: Date): Promise<boolean>;
}
