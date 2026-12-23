import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ConsoleMailer, createMailer, SmtpMailer } from '../src/mail/mailer.js';

describe('loadConfig', () => {
  it('parses validated configuration and applies defaults', () => {
    expect(loadConfig({
      DATABASE_URL: 'postgresql://placeholder.invalid/paysplit',
      PAYSTACK_SECRET_KEY: 'sk_test_<PAYSTACK_SECRET_KEY>',
    })).toMatchObject({ NODE_ENV: 'development', PORT: 3_000, COLLECTION_MODE: 'sandbox', PAYOUT_MODE: 'sandbox', ALLOW_SANDBOX_ROUTES: false, ADMIN_USER_IDS: [] });
    expect(loadConfig({
      DATABASE_URL: 'postgresql://placeholder.invalid/paysplit',
      PAYSTACK_SECRET_KEY: 'sk_test_<PAYSTACK_SECRET_KEY>',
    }).PREMBLY_API_KEY).toBeUndefined();
    expect(loadConfig({
      DATABASE_URL: 'postgresql://placeholder.invalid/paysplit',
      PAYSTACK_SECRET_KEY: 'sk_test_<PAYSTACK_SECRET_KEY>',
      PREMBLY_API_KEY: '<PREMBLY_API_KEY>',
    }).PREMBLY_API_KEY).toBe('<PREMBLY_API_KEY>');
    expect(loadConfig({
      DATABASE_URL: 'postgresql://placeholder.invalid/paysplit',
      PAYSTACK_SECRET_KEY: 'sk_test_<PAYSTACK_SECRET_KEY>',
      COLLECTION_MODE: 'paystack_dva',
    }).COLLECTION_MODE).toBe('paystack_dva');
  });

  it('fails fast when required config is missing or a non-test Paystack key is supplied', () => {
    expect(() => loadConfig({})).toThrow(/Invalid application configuration/);
    expect(() => loadConfig({
      DATABASE_URL: 'postgresql://placeholder.invalid/paysplit',
      PAYSTACK_SECRET_KEY: '<PAYSTACK_SECRET_KEY>',
    })).toThrow(/PAYSTACK_SECRET_KEY/);
  });

  it('accepts sandbox and Paystack payout modes', () => {
    const environment = {
      DATABASE_URL: 'postgresql://placeholder.invalid/paysplit',
      PAYSTACK_SECRET_KEY: 'sk_test_<PAYSTACK_SECRET_KEY>',
    };
    expect(loadConfig({ ...environment, PAYOUT_MODE: 'sandbox' }).PAYOUT_MODE).toBe('sandbox');
    expect(loadConfig({ ...environment, PAYOUT_MODE: 'paystack' }).PAYOUT_MODE).toBe('paystack');
    expect(() => loadConfig({ ...environment, PAYOUT_MODE: 'live' })).toThrow(/PAYOUT_MODE/);
  });

  it('parses restrictive CORS origins and the explicit sandbox-route override', () => {
    const environment = { DATABASE_URL: 'postgresql://placeholder.invalid/paysplit', PAYSTACK_SECRET_KEY: 'sk_test_<PAYSTACK_SECRET_KEY>' };
    expect(loadConfig({ ...environment, CORS_ORIGINS: 'https://app.example.test', ALLOW_SANDBOX_ROUTES: 'true' })).toMatchObject({
      CORS_ORIGINS: ['https://app.example.test'], ALLOW_SANDBOX_ROUTES: true,
    });
    expect(loadConfig({ ...environment, ALLOW_SANDBOX_ROUTES: 'false' }).ALLOW_SANDBOX_ROUTES).toBe(false);
    expect(() => loadConfig({ ...environment, ALLOW_SANDBOX_ROUTES: 'yes' })).toThrow(/ALLOW_SANDBOX_ROUTES/);
    expect(loadConfig({ ...environment, ADMIN_USER_IDS: '11111111-1111-4111-8111-111111111111' }).ADMIN_USER_IDS)
      .toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(() => loadConfig({ ...environment, ADMIN_USER_IDS: 'not-a-uuid' })).toThrow(/ADMIN_USER_IDS/);
    expect(() => loadConfig({ ...environment, CORS_ORIGINS: '*' })).toThrow(/CORS_ORIGINS/);
    expect(() => loadConfig({ ...environment, CORS_ORIGINS: 'https://app.example.test/path' })).toThrow(/CORS_ORIGINS/);
  });

  it('keeps JWT_SECRET optional for utility scripts and enforces its minimum when supplied', () => {
    const environment = {
      DATABASE_URL: 'postgresql://placeholder.invalid/paysplit',
      PAYSTACK_SECRET_KEY: 'sk_test_<PAYSTACK_SECRET_KEY>',
    };
    expect(loadConfig(environment).JWT_SECRET).toBeUndefined();
    expect(loadConfig({ ...environment, JWT_SECRET: '<JWT_SECRET_PLACEHOLDER_32_CHARS>' }).JWT_SECRET)
      .toBe('<JWT_SECRET_PLACEHOLDER_32_CHARS>');
    expect(() => loadConfig({ ...environment, JWT_SECRET: '<JWT_SECRET_SHORT>' })).toThrow(/JWT_SECRET/);
  });

  it('selects SMTP only when all SMTP values are configured', () => {
    const environment = {
      DATABASE_URL: 'postgresql://placeholder.invalid/paysplit',
      PAYSTACK_SECRET_KEY: 'sk_test_<PAYSTACK_SECRET_KEY>',
    };
    expect(createMailer(loadConfig({ ...environment, SMTP_HOST: 'mail.example.test' }))).toBeInstanceOf(ConsoleMailer);
    expect(createMailer(loadConfig({
      ...environment,
      SMTP_HOST: 'mail.example.test',
      SMTP_PORT: '465',
      SMTP_USER: '<SMTP_USER_PLACEHOLDER>',
      SMTP_PASSWORD: '<SMTP_PASSWORD_PLACEHOLDER>',
      MAIL_FROM: 'PaySplit <noreply@example.test>',
      APP_BASE_URL: 'https://app.example.test',
    }))).toBeInstanceOf(SmtpMailer);
  });
});
