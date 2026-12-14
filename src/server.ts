import { createServer } from 'http';
import config from './config';
import { handleLifecycle } from './infra/lifecycle';
import { closeMongo, connectMongo } from './infra/mongo';
import { closeRabbit, connectRabbit } from './infra/rabbitmq';
import { closeRedis, connectRedis } from './infra/redis';
import { closeSocket, startSocket } from './infra/socket';
import { logger } from './shared/logger';

const server = createServer();

// Longer than a typical proxy's 60s, so the proxy never reuses a dead socket.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

handleLifecycle(async () => {
  // closeSocket() also closes the HTTP server once it is attached to it.
  const drained = new Promise(resolve => server.close(resolve));
  await closeSocket();
  server.closeIdleConnections();
  await drained;
  await closeRabbit();
  await Promise.all([closeRedis(), closeMongo()]);
});

const main = async () => {
  await Promise.all([connectMongo(), connectRedis(), connectRabbit()]);
  // Loaded only now, because the rate limiters query Redis when imported.
  const { default: app } = await import('./app');
  server.on('request', app);
  await startSocket(server);
  server.listen(config.port, config.host, () =>
    logger.info(`API listening on ${config.host}:${config.port}`),
  );
};

main().catch(err => {
  logger.fatal({ err }, 'Startup failed');
  process.exit(1);
});
