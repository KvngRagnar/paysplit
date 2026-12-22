import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { registerAuthRoutes } from './auth/auth-routes.js';
import { AuthService } from './auth/auth-service.js';
import { MailerPasswordResetDelivery } from './auth/mailer-password-reset-delivery.js';
import { PrismaAuthRepository } from './auth/prisma-auth-repository.js';
import { PrismaClient } from '@prisma/client';
import { createMailer } from './mail/mailer.js';
import { createPaymentProvider } from './providers/paystack-provider.js';
import { SandboxCollectionProvider } from './providers/sandbox-collection-provider.js';
import { CoreService } from './core/core-service.js';
import { PrismaCoreRepository } from './core/prisma-core-repository.js';
import { registerCoreRoutes } from './core/core-routes.js';

const start = async (): Promise<void> => {
  const config = loadConfig();
  if (config.JWT_SECRET === undefined) throw new Error('JWT_SECRET is required to start the API server');
  const prisma = new PrismaClient();
  const repository = new PrismaAuthRepository(prisma);
  const paymentProvider = createPaymentProvider(config);
  const coreService = new CoreService(new PrismaCoreRepository(prisma), paymentProvider, new SandboxCollectionProvider());
  const mailer = createMailer(config);
  const resetDelivery = new MailerPasswordResetDelivery(
    mailer,
    config.APP_BASE_URL ?? `http://localhost:${config.PORT}`,
  );
  const authService = new AuthService(repository, config.JWT_SECRET, resetDelivery);
  const app = buildApp();
  registerAuthRoutes(app, authService);
  registerCoreRoutes(app, coreService, authService);
  app.addHook('onClose', async () => prisma.$disconnect());
  try {
    await app.listen({ host: '0.0.0.0', port: config.PORT });
  } catch (error) {
    app.log.error(error);
    process.exitCode = 1;
  }
};

await start();
