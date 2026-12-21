import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import type { AppConfig } from '../config.js';

export type MailMessage = { to: string; subject: string; text: string; html: string };

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

const redactTokenQueryParameters = (body: string): string =>
  body.replace(/([?&](?:token|resetToken)=)[^&#\s"']+/gi, '$1<REDACTED>');

export class ConsoleMailer implements Mailer {
  public constructor(private readonly nodeEnv: AppConfig['NODE_ENV']) {}

  public async send(message: MailMessage): Promise<void> {
    console.info('Mail delivery', { to: message.to, subject: message.subject });
    if (this.nodeEnv === 'development') {
      console.info('Mail body', {
        text: redactTokenQueryParameters(message.text),
        html: redactTokenQueryParameters(message.html),
      });
    }
  }
}

type CompleteSmtpConfig = {
  SMTP_HOST: string;
  SMTP_PORT: number;
  SMTP_USER: string;
  SMTP_PASSWORD: string;
  MAIL_FROM: string;
};

export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;

  public constructor(private readonly config: CompleteSmtpConfig) {
    this.transport = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_PORT === 465,
      auth: { user: config.SMTP_USER, pass: config.SMTP_PASSWORD },
    });
  }

  public async send(message: MailMessage): Promise<void> {
    await this.transport.sendMail({
      from: this.config.MAIL_FROM,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }
}

export const createMailer = (config: AppConfig): Mailer => {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, MAIL_FROM } = config;
  if (
    SMTP_HOST !== undefined && SMTP_PORT !== undefined && SMTP_USER !== undefined
    && SMTP_PASSWORD !== undefined && MAIL_FROM !== undefined
  ) {
    return new SmtpMailer({ SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, MAIL_FROM });
  }
  return new ConsoleMailer(config.NODE_ENV);
};
