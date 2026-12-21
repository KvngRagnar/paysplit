import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('parses validated configuration and applies defaults', () => {
    expect(loadConfig({
      DATABASE_URL: 'postgresql://placeholder.invalid/paysplit',
      PAYSTACK_SECRET_KEY: 'sk_test_<PAYSTACK_SECRET_KEY>',
    })).toMatchObject({ NODE_ENV: 'development', PORT: 3_000, COLLECTION_MODE: 'sandbox' });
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
});
