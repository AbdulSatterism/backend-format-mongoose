import { startSubscriptionMonitor } from './app/modules/subscription/subscription.monitor';
import config from './config';
import { handleLifecycle } from './infra/lifecycle';
import { closeMongo, connectMongo } from './infra/mongo';
import { closeRabbit, connectRabbit } from './infra/rabbitmq';
import { closeRedis, connectRedis } from './infra/redis';
import { startEmailWorker } from './jobs/email.job';
import { startStripeWorker } from './jobs/stripe.job';
import { logger } from './shared/logger';

/** Background process: queue consumers and scheduled jobs. No HTTP. */
let monitor: ReturnType<typeof startSubscriptionMonitor> | undefined;

handleLifecycle(async () => {
  await monitor?.stop();
  await closeRabbit(); // waits for running jobs
  await Promise.all([closeRedis(), closeMongo()]);
});

const main = async () => {
  await Promise.all([connectMongo(), connectRedis(), connectRabbit()]);
  startEmailWorker();
  startStripeWorker();
  if (config.run_cron) monitor = startSubscriptionMonitor();
  logger.info('Worker started');
};

main().catch(err => {
  logger.fatal({ err }, 'Startup failed');
  process.exit(1);
});
