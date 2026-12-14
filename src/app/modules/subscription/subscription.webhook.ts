import { Request, Response } from 'express';
import Stripe from 'stripe';
import config from '../../../config';
import { enqueueStripeJob, StripeJob } from '../../../jobs/stripe.job';
import { logger } from '../../../shared/logger';
import { stripe } from './stripe';
import { SubscriptionService } from './subscription.services';

/** Extracts what the worker needs, or null for events that we do not use. */
const toJob = (event: Stripe.Event): Omit<StripeJob, 'eventId'> | null => {
  const { type } = event;
  switch (type) {
    case 'checkout.session.completed': {
      const { subscription } = event.data.object;
      if (!subscription) return null;
      return {
        type,
        subscriptionId:
          typeof subscription === 'string' ? subscription : subscription.id,
      };
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed':
      return { type, subscriptionId: event.data.object.id };

    case 'invoice.paid':
    case 'invoice.payment_failed':
    case 'invoice.payment_action_required': {
      const invoice = event.data.object;
      const subscriptionId =
        SubscriptionService.getSubscriptionIdFromInvoice(invoice);
      if (!subscriptionId) return null; // a one-off invoice
      if (type === 'invoice.paid') return { type, subscriptionId };
      return {
        type,
        subscriptionId,
        failure: {
          attempts: invoice.attempt_count,
          message:
            type === 'invoice.payment_failed'
              ? 'Payment failed'
              : 'Payment action required',
        },
      };
    }

    default:
      return null;
  }
};

/**
 * Verifies the signature and queues the event. Replies 200 only once RabbitMQ
 * has stored it. If that fails, the error becomes a 500 and Stripe retries.
 * The route must use express.raw(), because the signature covers exact bytes.
 */
const handleWebhook = async (req: Request, res: Response): Promise<void> => {
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      req.headers['stripe-signature'] ?? '',
      config.stripe.webhook_secret,
    );
  } catch (err) {
    // Not the error itself: Stripe attaches the whole request body to it.
    logger.warn(
      { reason: (err as Error).name },
      '[Subscription] Webhook signature rejected',
    );
    res.status(400).send('Webhook signature verification failed');
    return;
  }

  const job = toJob(event);
  if (job) await enqueueStripeJob({ eventId: event.id, ...job });
  res.status(200).json({ received: true });
};

export const StripeWebhookController = { handleWebhook };
