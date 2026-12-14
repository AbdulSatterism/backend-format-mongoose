import { z } from 'zod';
import { SubscriptionService } from '../app/modules/subscription/subscription.services';
import { consume, publish, QUEUES } from '../infra/rabbitmq';
import { logger } from '../shared/logger';

const stripeJobSchema = z.object({
  eventId: z.string(),
  type: z.string(),
  subscriptionId: z.string(),
  failure: z.object({ attempts: z.number(), message: z.string() }).optional(),
});

export type StripeJob = z.infer<typeof stripeJobSchema>;

export const enqueueStripeJob = (job: StripeJob) => publish(QUEUES.stripe, job);

/**
 * The event only says "this subscription changed". The worker always reads the
 * current state from Stripe, so duplicate and out-of-order events are harmless.
 */
export const startStripeWorker = () =>
  consume(QUEUES.stripe, 1, async body => {
    const job = stripeJobSchema.parse(body);
    await SubscriptionService.syncById(job.subscriptionId, job.failure);
    logger.info(
      { eventId: job.eventId, type: job.type, sub: job.subscriptionId },
      'Stripe event processed',
    );
  });
