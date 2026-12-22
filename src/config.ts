import { z } from 'zod';

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  DATABASE_URL: z.string().min(1),
  PAYSTACK_SECRET_KEY: z.string().min(9).startsWith('sk_test_'),
  PAYOUT_MODE: z.enum(['sandbox', 'paystack']).default('sandbox'),
  PREMBLY_API_KEY: z.string().min(1).optional(),
  COLLECTION_MODE: z.enum(['sandbox', 'paystack_dva']).default('sandbox'),
  JWT_SECRET: z.string().min(32).optional(),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).optional(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  MAIL_FROM: z.string().min(1).optional(),
  APP_BASE_URL: z.string().url().optional(),
});

export type AppConfig = z.infer<typeof configSchema>;

export const loadConfig = (environment: NodeJS.ProcessEnv = process.env): AppConfig => {
  const result = configSchema.safeParse(environment);
  if (!result.success) {
    const details = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid application configuration: ${details}`);
  }
  return result.data;
};

export const loadDirectDatabaseUrl = (environment: NodeJS.ProcessEnv = process.env): string => {
  const result = z.object({ DIRECT_URL: z.string().url() }).safeParse(environment);
  if (!result.success) throw new Error('DIRECT_URL is missing or invalid');
  return result.data.DIRECT_URL;
};
