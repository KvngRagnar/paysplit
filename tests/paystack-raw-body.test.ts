import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

describe('Paystack raw body parser', () => {
  it('retains exact JSON bytes before exposing the parsed body', async () => {
    const app = buildApp();
    app.post('/webhooks/paystack', async (request) => ({
      raw: request.rawBody?.toString('utf8'),
      event: request.body,
    }));
    const raw = '{ "event" : "transfer.success", "data": {"amount":100} }';
    const response = await app.inject({
      method: 'POST',
      url: '/webhooks/paystack',
      headers: { 'content-type': 'application/json' },
      payload: raw,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ raw, event: { event: 'transfer.success', data: { amount: 100 } } });
    await app.close();
  });
});
