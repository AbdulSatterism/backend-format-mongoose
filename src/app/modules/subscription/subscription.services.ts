import type { Types } from 'mongoose';
import Stripe from 'stripe';
import { StatusCodes } from 'http-status-codes';

import { User } from '../user/user.model';
import type { IUser } from '../user/user.interface';
import type {
  ISubscription,
  SubscriptionStatus,
} from './subscription.interface';
import AppError from '../../errors/AppError';
import { stripe } from './stripe';
import config from '../../../config';
import { withLock } from '../../../infra/redis';
import { logger } from '../../../shared/logger';

type StripeSubscription = Stripe.Subscription;
type StripeSubscriptionStatus = StripeSubscription['status'];

/** Map Stripe's status enum to our normalized status. */
const mapStripeStatus = (s: StripeSubscriptionStatus): SubscriptionStatus => {
  switch (s) {
    case 'active':
    case 'trialing':
      return 'active';
    case 'past_due':
    case 'unpaid':
      return 'past_due';
    case 'canceled':
      return 'canceled';
    default: // incomplete, incomplete_expired, paused
      return 'inactive';
  }
};

/** Access is granted only while Stripe reports active/trialing. */
const computeIsActive = (s: StripeSubscriptionStatus): boolean =>
  s === 'active' || s === 'trialing';

/**
 * Read current period end. As of the Basil API (2025-03-31) this moved from the
 * Subscription object to each subscription ITEM. Read item-level first, fall
 * back to the legacy top-level field so it works on any pinned version.
 */
const getCurrentPeriodEnd = (sub: StripeSubscription): Date => {
  const itemEnd = sub.items?.data?.[0]?.current_period_end;
  const legacyEnd = (sub as unknown as { current_period_end?: number })
    .current_period_end;
  const unix = itemEnd ?? legacyEnd;
  return unix ? new Date(unix * 1000) : new Date();
};

/** Get current period start (item-level, with legacy fallback). */
const getCurrentPeriodStart = (sub: StripeSubscription): Date => {
  const itemStart = sub.items?.data?.[0]?.current_period_start;
  const legacyStart = (sub as unknown as { current_period_start?: number })
    .current_period_start;
  const unix = itemStart ?? legacyStart;
  return unix ? new Date(unix * 1000) : new Date();
};

/**
 * Extract the subscription id from an Invoice. Basil moved this to
 * invoice.parent.subscription_details.subscription (legacy invoice.subscription
 * also handled), and it may be a string id or an expanded object.
 */
const getSubscriptionIdFromInvoice = (
  invoice: Stripe.Invoice,
): string | null => {
  const parent = (
    invoice as unknown as {
      parent?: {
        subscription_details?: { subscription?: string | { id: string } };
      };
    }
  ).parent;
  const fromParent = parent?.subscription_details?.subscription;
  const fromLegacy = (
    invoice as unknown as { subscription?: string | { id: string } }
  ).subscription;
  const value = fromParent ?? fromLegacy;
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
};

const customerIdOf = (
  customer: string | Stripe.Customer | Stripe.DeletedCustomer,
): string => (typeof customer === 'string' ? customer : customer.id);

/* -------------------------------------------------------------------------- */
/* Customer management                                                        */
/* -------------------------------------------------------------------------- */

const getOrCreateCustomer = async (
  user: IUser & { _id: Types.ObjectId },
): Promise<string> => {
  const existing =
    user.stripe_customer_id || user.subscription?.stripeCustomerId;
  if (existing) return existing;

  try {
    const customer = await stripe.customers.create(
      {
        email: user.email,
        name: user.name,
        metadata: { userId: String(user._id) },
      },
      // Two parallel checkouts must not create two customers.
      { idempotencyKey: `customer:${String(user._id)}` },
    );

    await User.findByIdAndUpdate(user._id, {
      $set: { stripe_customer_id: customer.id },
    });

    logger.info(
      `[Subscription] Created Stripe customer ${customer.id} for user ${String(user._id)}`,
    );

    return customer.id;
  } catch (error) {
    logger.error(
      { err: error },
      `[Subscription] Failed to create Stripe customer for user ${String(user._id)}`,
    );
    throw new AppError(
      StatusCodes.INTERNAL_SERVER_ERROR,
      'Failed to create Stripe customer',
    );
  }
};

/* -------------------------------------------------------------------------- */
/* Checkout                                                                   */
/* -------------------------------------------------------------------------- */

/** States in which Stripe bills, or may soon bill, the customer. */
const BILLABLE = new Set<StripeSubscriptionStatus>([
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'paused',
]);

/** Asks Stripe, not our database, which can lag behind the webhooks. */
const findBillableSubscriptions = async (customerId: string) => {
  const { data } = await stripe.subscriptions.list({
    customer: customerId,
    status: 'all',
    limit: 100,
  });
  return data.filter(item => BILLABLE.has(item.status));
};

const openCheckout = async (userId: string) => {
  const user = await User.findById(userId);
  if (!user) throw new AppError(StatusCodes.NOT_FOUND, 'User not found');

  const customerId = await getOrCreateCustomer(user);

  const [existing] = await findBillableSubscriptions(customerId);
  if (existing) {
    await syncSubscriptionToDb(existing); // we may have missed its webhook
    throw new AppError(
      StatusCodes.CONFLICT,
      computeIsActive(existing.status)
        ? 'You already have an active subscription'
        : 'Your subscription has an unpaid invoice. Pay it or cancel the subscription first',
    );
  }

  // Sessions stay payable for 24 hours, so never leave two of them open: a
  // customer with two tabs could pay for both.
  const { price_id, success_url, cancel_url } = config.stripe;
  const open = await stripe.checkout.sessions.list({
    customer: customerId,
    status: 'open',
    limit: 100,
  });
  const reusable = open.data.find(
    session => session.url && session.metadata?.price === price_id,
  );
  for (const session of open.data) {
    if (session !== reusable) await stripe.checkout.sessions.expire(session.id);
  }
  if (reusable?.url) return { url: reusable.url, sessionId: reusable.id };

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    line_items: [{ price: price_id, quantity: 1 }],
    client_reference_id: userId,
    metadata: { price: price_id },
    subscription_data: { metadata: { userId } },
    success_url,
    cancel_url,
  });
  if (!session.url) {
    throw new AppError(
      StatusCodes.INTERNAL_SERVER_ERROR,
      'Stripe did not return a Checkout URL',
    );
  }
  logger.info({ userId, sessionId: session.id }, 'Checkout session created');
  return { url: session.url, sessionId: session.id };
};

/** The lock keeps parallel requests from each creating a session. */
const createCheckoutSession = async (userId: string) => {
  let result: { url: string; sessionId: string } | undefined;
  await withLock(`checkout:${userId}`, 60_000, async () => {
    result = await openCheckout(userId);
  });
  if (!result) {
    throw new AppError(
      StatusCodes.CONFLICT,
      'A checkout is already being created, please try again',
    );
  }
  return result;
};

/* -------------------------------------------------------------------------- */
/* Status + cancel                                                            */
/* -------------------------------------------------------------------------- */

const getStatus = async (userId: string) => {
  const user = await User.findById(userId);
  if (!user) throw new AppError(StatusCodes.NOT_FOUND, 'User not found');

  const sub = user.subscription;
  return {
    status: sub?.status ?? 'inactive',
    isActive: sub?.isActive ?? false,
    currentPeriodEnd: sub?.currentPeriodEnd
      ? sub.currentPeriodEnd.toISOString()
      : null,
    currentPeriodStart: sub?.currentPeriodStart
      ? sub.currentPeriodStart.toISOString()
      : null,
    stripeSubscriptionId: sub?.stripeSubscriptionId ?? null,
    cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
    canceledAt: sub?.canceledAt ? sub.canceledAt.toISOString() : null,
  };
};

const cancel = async (userId: string, immediately = false) => {
  const user = await User.findById(userId);
  if (!user) throw new AppError(StatusCodes.NOT_FOUND, 'User not found');

  const subId = user.subscription?.stripeSubscriptionId;
  if (!subId) {
    logger.warn(
      `[Subscription] User ${userId} attempted to cancel non-existent subscription`,
    );
    throw new AppError(StatusCodes.NOT_FOUND, 'No subscription to cancel');
  }

  try {
    const subscription = immediately
      ? await stripe.subscriptions.cancel(subId)
      : await stripe.subscriptions.update(subId, {
          cancel_at_period_end: true,
        });

    await syncSubscriptionToDb(subscription);

    logger.info(
      `[Subscription] Subscription ${subId} canceled (immediately: ${immediately}) for user ${userId}`,
    );

    return {
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      status: subscription.status,
    };
  } catch (error) {
    logger.error(
      { err: error },
      `[Subscription] Failed to cancel subscription ${subId} for user ${userId}`,
    );
    throw error;
  }
};

/**
 * Deletes the Stripe customer, which also cancels all of their subscriptions
 * immediately. Throws if Stripe cannot confirm it.
 */
const cancelForDeletedUser = async (user: IUser) => {
  const customerId =
    user.stripe_customer_id || user.subscription?.stripeCustomerId;
  if (!customerId) return;
  try {
    await stripe.customers.del(customerId);
  } catch (error) {
    const alreadyGone =
      error instanceof Stripe.errors.StripeInvalidRequestError &&
      error.code === 'resource_missing';
    if (!alreadyGone) throw error;
  }
};

/* -------------------------------------------------------------------------- */
/* Source of truth: sync                                                      */
/* -------------------------------------------------------------------------- */

const resolveUserFromSubscription = async (
  subscription: StripeSubscription,
) => {
  const metaUserId = subscription.metadata?.userId;
  if (metaUserId) {
    const byMeta = await User.findById(metaUserId);
    if (byMeta) return byMeta;
  }
  return User.findOne({
    stripe_customer_id: customerIdOf(subscription.customer),
  });
};

export interface PaymentFailure {
  attempts: number;
  message: string;
}

/**
 * Write the canonical Stripe subscription into our DB. Idempotent: it stores
 * state read from Stripe and never increments anything, so running it twice, or
 * after a newer event, gives the same result.
 */
const syncSubscriptionToDb = async (
  subscription: StripeSubscription,
  failure?: PaymentFailure,
) => {
  const user = await resolveUserFromSubscription(subscription);
  if (!user) {
    logger.warn(
      `[Subscription] No user found for subscription ${subscription.id}`,
    );
    return null;
  }

  const current = user.subscription;
  const isActive = computeIsActive(subscription.status);

  const isOther = !!current && current.stripeSubscriptionId !== subscription.id;

  // A late event about an OLD subscription must not cut off the current one.
  if (
    isOther &&
    !isActive &&
    (current.status === 'active' || current.status === 'past_due')
  ) {
    logger.info(
      { userId: user._id, ignored: subscription.id },
      'Ignored an older subscription',
    );
    return user;
  }
  if (isOther && isActive && current.isActive) {
    // Checkout prevents this. If it happens anyway, someone must refund one.
    logger.error(
      {
        userId: user._id,
        subscriptions: [current.stripeSubscriptionId, subscription.id],
      },
      'Customer may be paying for two subscriptions',
    );
  }

  const sameSubscription = current?.stripeSubscriptionId === subscription.id;
  const record: ISubscription = {
    stripeCustomerId: customerIdOf(subscription.customer),
    stripeSubscriptionId: subscription.id,
    stripePriceId: subscription.items?.data?.[0]?.price?.id || '',
    status: mapStripeStatus(subscription.status),
    currentPeriodStart: getCurrentPeriodStart(subscription),
    currentPeriodEnd: getCurrentPeriodEnd(subscription),
    canceledAt: subscription.canceled_at
      ? new Date(subscription.canceled_at * 1000)
      : undefined,
    cancelAtPeriodEnd: subscription.cancel_at_period_end || false,
    isActive,
    lastSyncedAt: new Date(),
    // Active means that the last invoice was paid, which clears any failure.
    failedAttempts: isActive
      ? 0
      : (failure?.attempts ?? (sameSubscription ? current.failedAttempts : 0)),
    lastErrorMessage: isActive
      ? undefined
      : (failure?.message ??
        (sameSubscription ? current.lastErrorMessage : undefined)),
  };

  const updated = await User.findByIdAndUpdate(
    user._id,
    { $set: { subscription: record } },
    { returnDocument: 'after' },
  );
  logger.info(
    `[Subscription] Synced subscription ${subscription.id} for user ${String(user._id)}. Status: ${record.status}, isActive: ${record.isActive}`,
  );
  return updated;
};

/**
 * Reads the current state from Stripe, then stores it. If the subscription has
 * ended but the customer has another active one, stores that one instead.
 */
const syncById = async (subscriptionId: string, failure?: PaymentFailure) => {
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  if (
    !BILLABLE.has(subscription.status) &&
    (await resolveUserFromSubscription(subscription))
  ) {
    const others = await findBillableSubscriptions(
      customerIdOf(subscription.customer),
    );
    const active = others.find(item => computeIsActive(item.status));
    if (active) {
      // Store the end of the old one first, or the new one looks like a duplicate.
      await syncSubscriptionToDb(subscription);
      return syncSubscriptionToDb(active);
    }
  }
  return syncSubscriptionToDb(subscription, failure);
};

/**
 * Stores every billable subscription created in the last `days`. Finds buyers
 * whose first webhook was lost, whom our database knows nothing about.
 */
const syncRecent = async (days: number) => {
  const since = Math.floor(Date.now() / 1000) - days * 24 * 60 * 60;
  let count = 0;
  for await (const subscription of stripe.subscriptions.list({
    created: { gte: since },
    status: 'all',
    limit: 100,
  })) {
    if (!BILLABLE.has(subscription.status)) continue;
    await syncSubscriptionToDb(subscription);
    count++;
  }
  return count;
};

export const SubscriptionService = {
  createCheckoutSession,
  getStatus,
  cancel,
  cancelForDeletedUser,
  syncSubscriptionToDb,
  syncById,
  syncRecent,
  getSubscriptionIdFromInvoice,
};
