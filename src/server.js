import http from 'node:http';
import { env } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { connectRedis, disconnectRedis } from './config/redis.js';
import { logger } from './utils/logger.js';
import { createApp } from './app.js';

let server = null;
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info({ signal }, 'Graceful shutdown initiated');

  const forceExitTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  try {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      logger.info('HTTP server closed');
    }
    await disconnectRedis();
    await disconnectDatabase();
    logger.info('Shutdown complete');
    process.exit(0);
  } catch (err) {
    logger.error({ err: err.message }, 'Error during graceful shutdown');
    process.exit(1);
  }
}

async function startServer() {
  try {
    await connectDatabase();
    await connectRedis();

    const app = createApp();
    server = http.createServer(app);

    server.listen(env.PORT, () => {
      logger.info(
        {
          port: env.PORT,
          env: env.NODE_ENV,
          aiProvider: env.AI_PROVIDER,
          dbName: env.CHATBOT_DB_NAME,
        },
        'Chatbot backend server started'
      );
    });

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('unhandledRejection', (reason) => {
      logger.error({ reason }, 'Unhandled promise rejection');
    });
    process.on('uncaughtException', (err) => {
      logger.fatal({ err: err.message, stack: err.stack }, 'Uncaught exception');
      shutdown('uncaughtException');
    });
  } catch (err) {
    logger.fatal({ err: err.message }, 'Failed to start chatbot backend');
    process.exit(1);
  }
}

startServer();
