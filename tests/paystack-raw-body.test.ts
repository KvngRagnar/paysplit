import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

describe('Paystack raw body parser', () => {
  it('parses an empty JSON body as an object and retains the empty raw buffer', async () => {
    const app = buildApp();
    app.post('/empty-json', async (request) => ({ rawLength: request.rawBody?.length, body: request.body }));
    const response = await app.inject({ method: 'POST', url: '/empty-json', headers: { 'content-type': 'application/json' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ rawLength: 0, body: {} });
    await app.close();
  });

  it('returns INVALID_JSON for malformed JSON without logging the body', async () => {
    const logs: string[] = [];
    const app = buildApp({ level: 'error', stream: { write: (chunk: string): void => { logs.push(chunk); } } });
    app.post('/malformed-json', async () => ({ ok: true }));
    const privateBody = '{"private":"malformed-json-body-marker"';
    const response = await app.inject({
      method: 'POST', url: '/malformed-json', headers: { 'content-type': 'application/json' }, payload: privateBody,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({ code: 'INVALID_JSON', message: 'Request body contains invalid JSON' });
    expect(logs.join('')).not.toContain(privateBody);
    expect(logs.join('')).not.toContain('malformed-json-body-marker');
    await app.close();
  });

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

  it('passes the exact retained bytes to webhook signature verification', async () => {
    const app = buildApp();
    const raw = Buffer.from('{ "event" : "transfer.success", "data": {"reference":"test-reference"} }');
    const expectedSignature = 'valid-test-signature';
    app.post('/signed-webhook-test', async (request, reply) => {
      const signature = request.headers['x-paystack-signature'];
      const verifies = request.rawBody?.equals(raw) === true && signature === expectedSignature;
      return reply.code(verifies ? 200 : 401).send({ verifies });
    });
    const response = await app.inject({
      method: 'POST', url: '/signed-webhook-test',
      headers: { 'content-type': 'application/json', 'x-paystack-signature': expectedSignature }, payload: raw,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ verifies: true });
    await app.close();
  });
});
