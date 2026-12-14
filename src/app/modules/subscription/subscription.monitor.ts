import { trusted } from 'mongoose';
import cron from 'node-cron';
import config from '../../../config';
import { withLock } from '../../../infra/redis';
import { logger } from '../../../shared/logger';
import { User } from '../user/user.model';
import { SubscriptionService } from './subscription.services';

/**
 * Reconciliation: a safety net for webhooks that never arrived. Webhooks stay
 * the primary source of updates; this job only repairs drift.
 */
const LOCK_TTL_MS = 30 * 60 * 1000;
/** Longer than any gap between runs, so nothing falls in between. */
const LOOKBACK_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const reconcile = async (): Promise<void> => {
  let processed = 0;
  let errors = 0;

  const recent = await SubscriptionService.syncRecent(LOOKBACK_DAYS);

  // A cursor streams users instead of loading them all into memory.
  const cursor = User.find({
    // past_due is included, so a missed "recovered" event is repaired too.
    'subscription.status': trusted({ $in: ['active', 'past_due'] }),
  })
    .select('subscription')
    .lean()
    .cursor();

  for await (const { _id, subscription } of cursor) {
    if (!subscription) continue;
    processed++;
    try {
      const updated = await SubscriptionService.syncById(
        subscription.stripeSubscriptionId,
      );
      const { status, currentPeriodEnd } = updated?.subscription ?? {};
      const daysLate = currentPeriodEnd
        ? Math.floor((Date.now() - currentPeriodEnd.getTime()) / MS_PER_DAY)
        : 0;
      if (
        status === 'past_due' &&
        daysLate > config.subscription.past_due_grace_days
      ) {
        logger.warn({ userId: _id, daysLate }, 'Subscription long past due');
      }
    } catch (err) {
      errors++;
      logger.error({ err, userId: _id }, 'Subscription reconciliation failed');
    }
  }

  logger.info(
    { recent, processed, errors },
    'Subscription reconciliation finished',
  );
};

/** Returns false if another process is already running it. */
export const runReconciliation = () =>
  withLock('subscription-monitor', LOCK_TTL_MS, reconcile);

/** Every worker schedules the job; the Redis lock lets only one run it. */
export const startSubscriptionMonitor = () => {
  const task = cron.schedule(config.subscription.monitor_schedule, () =>
    runReconciliation().catch(err =>
      logger.error({ err }, 'Subscription reconciliation could not run'),
    ),
  );
  logger.info(
    { schedule: config.subscription.monitor_schedule },
    'Subscription monitor scheduled',
  );
  return task;
};
