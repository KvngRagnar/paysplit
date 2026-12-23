import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

describe('GET /health', () => {
  it('returns a simple health response without database access', async () => {
    const app = buildApp();
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    await app.close();
  });

  it('logs unexpected errors with request metadata but no request body content', async () => {
    const logs: string[] = [];
    const app = buildApp({ level: 'error', stream: { write: (chunk: string): void => { logs.push(chunk); } } });
    app.post('/sensitive-error', async (request) => {
      const body = request.body as Record<string, string>;
      throw new Error(`Unexpected failure ${JSON.stringify(body)} at https://user:password@example.invalid/path?token=private-token PREMBLY_API_KEY=private-api-key`);
    });
    const sensitive = {
      privateValue: 'BODY_CONTENT_MUST_NOT_APPEAR', password: 'PASSWORD_SENTINEL', token: 'TOKEN_SENTINEL',
      nin: '12345678901', accountNumber: 'FULL_ACCOUNT_NUMBER_SENTINEL', image: 'IMAGE_BASE64_SENTINEL', apiKey: 'API_KEY_SENTINEL',
    };
    const response = await app.inject({ method: 'POST', url: '/sensitive-error?query-secret=also-private', payload: sensitive });
    expect(response.statusCode).toBe(500);
    const logOutput = logs.join('');
    expect(logOutput).toContain('requestId');
    expect(logOutput).toContain('method');
    expect(logOutput).toContain('/sensitive-error');
    expect(logOutput).toContain('errorName');
    expect(logOutput).toContain('message');
    expect(logOutput).toContain('stack');
    for (const value of Object.values(sensitive)) expect(logOutput).not.toContain(value);
    expect(logOutput).not.toContain('query-secret');
    expect(logOutput).not.toContain('user:password');
    expect(logOutput).not.toContain('private-token');
    expect(logOutput).not.toContain('private-api-key');
    await app.close();
  });

  it('adds Helmet headers and only grants CORS to explicitly configured origins', async () => {
    const app = buildApp(false, { corsOrigins: ['https://app.example.test'] });
    const allowed = await app.inject({ method: 'GET', url: '/health', headers: { origin: 'https://app.example.test' } });
    expect(allowed.headers['access-control-allow-origin']).toBe('https://app.example.test');
    expect(allowed.headers['x-content-type-options']).toBe('nosniff');
    const denied = await app.inject({ method: 'GET', url: '/health', headers: { origin: 'https://evil.example.test' } });
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    await app.close();
  });

  it('redacts query-string tokens from Fastify request logs', async () => {
    const logs: string[] = [];
    const app = buildApp({
      level: 'info',
      stream: { write: (chunk: string): void => { logs.push(chunk); } },
      redact: { paths: ['req.url'], censor: '[REDACTED]' },
    });
    await app.inject({ method: 'GET', url: '/health?access_token=QUERY_TOKEN_SENTINEL' });
    expect(logs.join('')).not.toContain('QUERY_TOKEN_SENTINEL');
    await app.close();
  });
});
