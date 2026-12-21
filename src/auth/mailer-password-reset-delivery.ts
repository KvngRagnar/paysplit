import type { Mailer } from '../mail/mailer.js';
import type { PasswordResetDelivery } from './auth-service.js';

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

export class MailerPasswordResetDelivery implements PasswordResetDelivery {
  public constructor(private readonly mailer: Mailer, private readonly appBaseUrl: string) {}

  public async sendPasswordReset(email: string, resetToken: string): Promise<void> {
    const resetUrl = new URL('/auth/password/reset', this.appBaseUrl);
    resetUrl.searchParams.set('token', resetToken);
    const link = resetUrl.toString();
    await this.mailer.send({
      to: email,
      subject: 'Reset your PaySplit password',
      text: `Use this link to reset your PaySplit password: ${link}\nIf you did not request this, ignore this email.`,
      html: `<p>Use this link to reset your PaySplit password:</p><p><a href="${escapeHtml(link)}">Reset password</a></p><p>If you did not request this, ignore this email.</p>`,
    });
  }
}
