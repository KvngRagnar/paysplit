import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const start = async (): Promise<void> => {
  const config = loadConfig();
  const app = buildApp();
  try {
    await app.listen({ host: '0.0.0.0', port: config.PORT });
  } catch (error) {
    app.log.error(error);
    process.exitCode = 1;
  }
};

await start();
