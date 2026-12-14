import { logger } from '../shared/logger';

const FORCE_EXIT_MS = 25_000;

/**
 * Runs `stop` once on SIGTERM/SIGINT and exits. Fatal errors also exit, so the
 * orchestrator restarts a clean process.
 */
export const handleLifecycle = (stop: () => Promise<void>) => {
  let stopping = false;

  const shutdown = async (reason: string, exitCode: number) => {
    if (stopping) return;
    stopping = true;
    logger.info({ reason }, 'Shutting down');
    setTimeout(() => {
      logger.error('Shutdown timed out, forcing exit');
      process.exit(1);
    }, FORCE_EXIT_MS).unref();

    try {
      await stop();
    } catch (err) {
      logger.error({ err }, 'Error during shutdown');
      exitCode = 1;
    }
    process.exit(exitCode);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
  process.on('SIGINT', () => void shutdown('SIGINT', 0));
  process.on('uncaughtException', err => {
    logger.fatal({ err }, 'Uncaught exception');
    void shutdown('uncaughtException', 1);
  });
  process.on('unhandledRejection', err => {
    logger.fatal({ err }, 'Unhandled rejection');
    void shutdown('unhandledRejection', 1);
  });
};
