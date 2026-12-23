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
import { PrismaSplitRepository } from './split/prisma-split-repository.js';
import { PaystackWebhookService, SplitOrchestrator } from './split/split-orchestrator.js';
import { registerSplitRoutes } from './split/split-routes.js';
import { PremblyKycProvider } from './kyc/prembly-kyc-provider.js';
import { PrismaKycRepository } from './kyc/prisma-kyc-repository.js';
import { KycService } from './kyc/kyc-service.js';
import { registerKycRoutes } from './kyc/kyc-routes.js';
import { PrismaReportingRepository } from './reporting/prisma-reporting-repository.js';
import { registerReportingRoutes } from './reporting/reporting-routes.js';
import { PgBoss } from 'pg-boss';
import { schedulerErrorFields, startTransferRetryScheduler } from './split/transfer-retry-job.js';
import { PrismaNotificationRepository } from './notifications/prisma-notification-repository.js';
import { NotificationService } from './notifications/notification-service.js';
import { registerNotificationRoutes } from './notifications/notification-routes.js';

const start = async (): Promise<void> => {
  const config = loadConfig();
  if (config.JWT_SECRET === undefined) throw new Error('JWT_SECRET is required to start the API server');
  const prisma = new PrismaClient({ transactionOptions: { maxWait: 10000, timeout: 30000 } });
  const repository = new PrismaAuthRepository(prisma);
  const paymentProvider = createPaymentProvider(config);
  const coreService = new CoreService(new PrismaCoreRepository(prisma), paymentProvider, new SandboxCollectionProvider());
  const splitRepository = new PrismaSplitRepository(prisma);
  const mailer = createMailer(config);
  const resetDelivery = new MailerPasswordResetDelivery(
    mailer,
    config.APP_BASE_URL ?? `http://localhost:${config.PORT}`,
  );
  const authService = new AuthService(repository, config.JWT_SECRET, resetDelivery);
  const app = buildApp({
    level: config.NODE_ENV === 'development' ? 'info' : 'warn',
    redact: {
      paths: [
        'req.url',
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-api-key"]',
        'req.headers["x-paystack-signature"]',
      ],
      censor: '[REDACTED]',
    },
  }, {
    corsOrigins: config.CORS_ORIGINS ?? [],
  });
  const splitService = new SplitOrchestrator(splitRepository, paymentProvider, undefined, undefined, {
    warn: (fields, message): void => { app.log.warn(fields, message); },
  }, new NotificationService(new PrismaNotificationRepository(prisma), mailer, {
    warn: (fields, message): void => { app.log.warn(fields, message); },
  }));
  const webhookService = new PaystackWebhookService(paymentProvider, splitRepository, splitService);
  let boss: PgBoss | undefined;
  let schedulerStarted = false;
  try {
    boss = new PgBoss(config.DATABASE_URL);
    schedulerStarted = await startTransferRetryScheduler(boss, splitService, {
      error: (fields, message): void => { app.log.error(fields, message); },
    });
  } catch (error) {
    app.log.error(schedulerErrorFields(error), 'pg-boss error');
  }
  const kycService = new KycService(
    new PrismaKycRepository(prisma),
    new PremblyKycProvider(config.PREMBLY_API_KEY),
    { warn: (fields, message): void => { app.log.warn(fields, message); } },
    new NotificationService(new PrismaNotificationRepository(prisma), mailer, {
      warn: (fields, message): void => { app.log.warn(fields, message); },
    }),
  );
  registerAuthRoutes(app, authService);
  registerCoreRoutes(app, coreService, authService);
  registerSplitRoutes(app, splitService, webhookService, authService, config.COLLECTION_MODE, config.NODE_ENV, config.PAYOUT_MODE, config.ALLOW_SANDBOX_ROUTES, config.ADMIN_USER_IDS);
  registerKycRoutes(app, kycService, authService);
  registerReportingRoutes(app, new PrismaReportingRepository(prisma), authService);
  registerNotificationRoutes(app, new NotificationService(new PrismaNotificationRepository(prisma), mailer, {
    warn: (fields, message): void => { app.log.warn(fields, message); },
  }), authService);
  app.addHook('onClose', async () => {
    if (schedulerStarted && boss !== undefined) await boss.stop();
    await prisma.$disconnect();
  });
  try {
    await app.listen({ host: '0.0.0.0', port: config.PORT });
    app.log.info({ port: config.PORT }, 'PaySplit API listening');
    void splitService.runScheduledCycles(new Date().getUTCDate(), true).catch((error: unknown) => {
      app.log.error(schedulerErrorFields(error), 'Pay-cycle startup catch-up failed');
    });
  } catch (error) {
    app.log.error(error);
    process.exitCode = 1;
  }
};

await start();
