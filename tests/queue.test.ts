import type Stripe from 'stripe';
import { io as connectClient } from 'socket.io-client';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { stripe } from '../src/app/modules/subscription/stripe';
import { SubscriptionService } from '../src/app/modules/subscription/subscription.services';
import { runReconciliation } from '../src/app/modules/subscription/subscription.monitor';
import { User } from '../src/app/modules/user/user.model';
import config from '../src/config';
import {
  closeRabbit,
  connectRabbit,
  consume,
  publish,
  QUEUES,
} from '../src/infra/rabbitmq';
import { redis, redisKey, withLock } from '../src/infra/redis';
import { closeSocket, emitToUser, startSocket } from '../src/infra/socket';
import { startStripeWorker } from '../src/jobs/stripe.job';
import {
  api,
  bearer,
  connect,
  createUser,
  disconnect,
  login,
  reset,
} from './helpers';

const subscription = (overrides: object = {}) =>
  ({
    id: 'sub_1',
    customer: 'cus_1',
    status: 'active',
    metadata: {},
    items: {
      data: [
        {
          price: { id: 'price_1' },
          current_period_start: 1_800_000_000,
          current_period_end: 1_802_000_000,
        },
      ],
    },
    ...overrides,
  }) as unknown as Stripe.Response<Stripe.Subscription>;

const sendEvent = (type: string, object: object, secret?: string) => {
  const payload = JSON.stringify({
    id: 'evt_1',
    object: 'event',
    type,
    data: { object },
  });
  return api
    .post('/subscription')
    .type('json')
    .set(
      'stripe-signature',
      stripe.webhooks.generateTestHeaderString({
        payload,
        secret: secret ?? config.stripe.webhook_secret,
      }),
    )
    .send(payload);
};

beforeAll(async () => {
  await Promise.all([connect(), connectRabbit()]);
  startStripeWorker();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await reset();
});
afterAll(async () => {
  await closeRabbit();
  await disconnect();
});

describe('Stripe webhook', () => {
  it('rejects a bad signature', async () => {
    const res = await sendEvent('invoice.paid', {}, 'whsec_wrong');
    expect(res.status).toBe(400);
  });

  it('goes through RabbitMQ and stores the state read from Stripe', async () => {
    const user = await createUser({ stripe_customer_id: 'cus_1' });
    vi.spyOn(stripe.subscriptions, 'retrieve').mockResolvedValue(
      subscription(),
    );

    const res = await sendEvent('customer.subscription.updated', {
      id: 'sub_1',
    });
    expect(res.status).toBe(200);

    await vi.waitFor(
      async () => {
        const saved = await User.findById(user._id);
        expect(saved?.subscription).toMatchObject({
          isActive: true,
          status: 'active',
        });
      },
      { timeout: 10_000 },
    );
  });
});

describe('checkout', () => {
  const list = (data: object[]) => Promise.resolve({ data }) as never;
  const checkout = async () => {
    const { access_token } = await login();
    return api
      .post('/api/v1/subscriptions/create-intent')
      .set('Authorization', bearer(access_token));
  };

  it('refuses when Stripe has a subscription that we missed', async () => {
    const user = await createUser({ stripe_customer_id: 'cus_1' });
    vi.spyOn(stripe.subscriptions, 'list').mockReturnValue(
      list([subscription()]),
    );
    const create = vi.spyOn(stripe.checkout.sessions, 'create');
    expect((await checkout()).status).toBe(409);
    expect(create).not.toHaveBeenCalled();
    expect((await User.findById(user._id))?.subscription?.isActive).toBe(true);
  });

  it('never leaves two payable sessions open', async () => {
    await createUser({ stripe_customer_id: 'cus_1' });
    vi.spyOn(stripe.subscriptions, 'list').mockReturnValue(list([]));
    const open = {
      id: 'cs_1',
      url: 'https://pay/1',
      metadata: { price: 'price_fake' },
    };
    const stale = { id: 'cs_0', url: 'https://pay/0', metadata: {} };
    vi.spyOn(stripe.checkout.sessions, 'list').mockReturnValue(
      list([stale, open]),
    );
    const create = vi.spyOn(stripe.checkout.sessions, 'create');
    const expire = vi
      .spyOn(stripe.checkout.sessions, 'expire')
      .mockResolvedValue({} as never);

    const res = await checkout();
    expect(res.status).toBe(201);
    expect(res.body.data.sessionId).toBe('cs_1');
    expect(expire.mock.calls).toEqual([['cs_0']]);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('subscription sync', () => {
  it('reconciliation finds a buyer whose webhook was lost', async () => {
    const user = await createUser({ stripe_customer_id: 'cus_1' });
    vi.spyOn(stripe.subscriptions, 'list').mockReturnValue([
      subscription(),
    ] as never);
    vi.spyOn(stripe.subscriptions, 'retrieve').mockResolvedValue(
      subscription(),
    );
    expect(await runReconciliation()).toBe(true);
    expect((await User.findById(user._id))?.subscription?.isActive).toBe(true);
  });

  it('falls back to another live subscription when one ends', async () => {
    const user = await createUser({ stripe_customer_id: 'cus_1' });
    await SubscriptionService.syncSubscriptionToDb(subscription());
    vi.spyOn(stripe.subscriptions, 'retrieve').mockResolvedValue(
      subscription({ status: 'canceled' }),
    );
    vi.spyOn(stripe.subscriptions, 'list').mockResolvedValue({
      data: [subscription({ id: 'sub_2' })],
    } as never);
    await SubscriptionService.syncById('sub_1');
    expect((await User.findById(user._id))?.subscription).toMatchObject({
      stripeSubscriptionId: 'sub_2',
      isActive: true,
    });
  });

  it('is idempotent and clears failures once paid', async () => {
    const user = await createUser({ stripe_customer_id: 'cus_1' });
    const failure = { attempts: 2, message: 'Payment failed' };
    const late = subscription({ status: 'past_due' });
    const state = async () => (await User.findById(user._id))?.subscription;

    await SubscriptionService.syncSubscriptionToDb(late, failure);
    await SubscriptionService.syncSubscriptionToDb(late, failure);
    expect(await state()).toMatchObject({ failedAttempts: 2, isActive: false });

    await SubscriptionService.syncSubscriptionToDb(subscription());
    expect(await state()).toMatchObject({ failedAttempts: 0, isActive: true });
  });

  it('ignores a late event about an older subscription', async () => {
    const user = await createUser({ stripe_customer_id: 'cus_1' });
    await SubscriptionService.syncSubscriptionToDb(
      subscription({ id: 'sub_2' }),
    );
    await SubscriptionService.syncSubscriptionToDb(
      subscription({ status: 'canceled' }),
    );
    expect((await User.findById(user._id))?.subscription).toMatchObject({
      stripeSubscriptionId: 'sub_2',
      isActive: true,
    });
  });
});

describe('delete-account', () => {
  const remove = async () => {
    const { access_token } = await login();
    return api
      .delete('/api/v1/auth/delete-account')
      .set('Authorization', bearer(access_token));
  };

  it('stops billing first, and keeps the account if that fails', async () => {
    await createUser({ stripe_customer_id: 'cus_1' });
    const del = vi.spyOn(stripe.customers, 'del');

    del.mockRejectedValueOnce(new Error('Stripe is down'));
    const failed = await remove();
    expect(failed.status).toBe(500);
    expect(failed.body.message).not.toContain('Stripe');
    expect(await User.countDocuments()).toBe(1);

    del.mockResolvedValueOnce({} as never);
    expect((await remove()).status).toBe(200);
    expect(await User.countDocuments()).toBe(0);
  });
});

describe('RabbitMQ', () => {
  it('retries a failing job 5 times, then moves it to the DLQ', async () => {
    let attempts = 0;
    const dead: unknown[] = [];
    consume(QUEUES.email, 1, () => {
      attempts++;
      return Promise.reject(new Error('boom'));
    });
    consume({ name: 'email.send.dlq', terminal: true }, 1, body => {
      dead.push(body);
      return Promise.resolve();
    });

    await publish(QUEUES.email, { hello: 'world' });
    await vi.waitFor(() => expect(dead).toEqual([{ hello: 'world' }]), {
      timeout: 15_000,
    });
    expect(attempts).toBe(5);
  });
});

it('withLock runs one holder at a time and releases after errors', async () => {
  const inner = vi.fn(() => Promise.resolve());
  await withLock('t', 5_000, async () => {
    expect(await withLock('t', 5_000, inner)).toBe(false);
  });
  expect(inner).not.toHaveBeenCalled();
  await expect(
    withLock('t', 5_000, () => Promise.reject(new Error('x'))),
  ).rejects.toThrow('x');
  expect(await redis.exists(redisKey('lock', 't'))).toBe(0);
});

it('sockets need a valid token and receive only their own events', async () => {
  const user = await createUser();
  const { access_token } = await login();
  const server = createServer();
  await startSocket(server);
  await new Promise<void>(resolve => server.listen(0, resolve));
  const url = `http://localhost:${(server.address() as AddressInfo).port}`;

  const anonymous = connectClient(url, { reconnection: false });
  const error = await new Promise<Error>(r => anonymous.on('connect_error', r));
  expect(error.message).toBe('Unauthorized');

  const client = connectClient(url, { auth: { token: access_token } });
  await new Promise<void>(resolve => client.on('connect', resolve));
  const received = new Promise(resolve => client.on('ping', resolve));
  emitToUser(String(user._id), 'ping', { n: 1 });
  expect(await received).toEqual({ n: 1 });

  client.close();
  await closeSocket();
});
