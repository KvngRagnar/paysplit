import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { registerAuthRoutes } from './auth/auth-routes.js';
import { AuthService, type PasswordResetDelivery } from './auth/auth-service.js';
import { PrismaAuthRepository } from './auth/prisma-auth-repository.js';
import { PrismaClient } from '@prisma/client';

const start = async (): Promise<void> => {
  const config = loadConfig();
  if (config.JWT_SECRET === undefined) throw new Error('JWT_SECRET is required to start the API server');
  const prisma = new PrismaClient();
  const repository = new PrismaAuthRepository(prisma);
  const resetDelivery: PasswordResetDelivery = {
    async sendPasswordReset(): Promise<void> {
      throw new Error('Password reset email delivery is not configured');
    },
  };
  const authService = new AuthService(repository, config.JWT_SECRET, resetDelivery);
  const app = buildApp();
  registerAuthRoutes(app, authService);
  app.addHook('onClose', async () => prisma.$disconnect());
  try {
    await app.listen({ host: '0.0.0.0', port: config.PORT });
  } catch (error) {
    app.log.error(error);
    process.exitCode = 1;
  }
};

await start();
