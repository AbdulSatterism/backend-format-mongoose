import {
  Connection,
  Consumer,
  ConsumerStatus,
  Publisher,
} from 'rabbitmq-client';
import config from '../config';
import { logger } from '../shared/logger';

/**
 * Topology, per work queue `q`:
 *
 *   q        -- handler fails -->  q.retry  -- after a delay -->  q
 *   q        -- maxAttempts failures ------------------------------>  q.dlq
 *
 * All queues are durable quorum queues. Messages in `q.dlq` stay there until an
 * operator inspects or replays them. Delivery is at-least-once, so every
 * handler must be idempotent.
 */
const DEFAULT_MAX_ATTEMPTS = 5;

const quorumQueue = (queue: string, args: Record<string, unknown> = {}) => ({
  queue,
  durable: true,
  arguments: { 'x-queue-type': 'quorum' as const, ...args },
});

/** Dead-letters to `target` through the default exchange without losing messages. */
const deadLetterTo = (target: string) => ({
  'x-dead-letter-exchange': '',
  'x-dead-letter-routing-key': target,
  'x-dead-letter-strategy': 'at-least-once',
  'x-overflow': 'reject-publish' as const,
});

export interface QueueDefinition {
  name: string;
  /** Process messages strictly one at a time across every worker. */
  serial?: boolean;
  /** Failures before the job moves to the DLQ. Default: 5. */
  maxAttempts?: number;
  /** Has no retry or dead-letter queue of its own (it IS a *.dlq). */
  terminal?: boolean;
}

const declarations = ({ name, serial, terminal }: QueueDefinition) => {
  if (terminal) return [quorumQueue(name)];
  return [
    quorumQueue(name, {
      ...deadLetterTo(`${name}.retry`),
      ...(serial && { 'x-single-active-consumer': true }),
    }),
    quorumQueue(`${name}.retry`, {
      ...deadLetterTo(name),
      'x-message-ttl': config.job_retry_delay_ms,
    }),
    quorumQueue(`${name}.dlq`),
  ];
};

export const QUEUES = {
  email: { name: 'email.send' },
  // One hour of retries. Stripe got a 200, so it will not send the event again.
  stripe: { name: 'stripe.events', serial: true, maxAttempts: 120 },
} satisfies Record<string, QueueDefinition>;

let connection: Connection | undefined;
let publisher: Publisher | undefined;
const consumers: Consumer[] = [];

export const connectRabbit = async () => {
  connection = new Connection({
    url: config.rabbitmq_url,
    connectionName: config.app_name,
    acquireTimeout: 2_500,
    retryLow: 500,
    retryHigh: 10_000,
  });
  connection.on('error', err => logger.error({ err }, 'RabbitMQ error'));
  connection.on('connection', () => logger.info('RabbitMQ connected'));

  publisher = connection.createPublisher({
    confirm: true,
    maxAttempts: 2,
    queues: Object.values<QueueDefinition>(QUEUES).flatMap(declarations),
  });

  await connection.onConnect(15_000);
};

export const isRabbitReady = () => connection?.ready ?? false;

/** Resolves only after the broker has confirmed that it stored the message. */
export const publish = async (queue: QueueDefinition, body: object) => {
  if (!publisher) throw new Error('RabbitMQ is not connected');
  await publisher.send({ routingKey: queue.name, durable: true }, body);
};

/** How many times this message was already rejected by `queue`. */
const previousFailures = (
  headers: Record<string, unknown> | undefined,
  queue: string,
): number => {
  const deaths = headers?.['x-death'];
  if (!Array.isArray(deaths)) return 0;
  const entry = deaths.find(
    death => death?.queue === queue && death?.reason === 'rejected',
  );
  return Number(entry?.count ?? 0);
};

export const consume = (
  queue: QueueDefinition,
  concurrency: number,
  handler: (body: unknown) => Promise<void>,
) => {
  if (!connection) throw new Error('RabbitMQ is not connected');
  const [queueOptions] = declarations(queue);

  const consumer = connection.createConsumer(
    {
      queue: queue.name,
      queueOptions,
      qos: { prefetchCount: concurrency },
      concurrency,
      requeue: false,
    },
    async message => {
      try {
        await handler(message.body);
        return ConsumerStatus.ACK;
      } catch (err) {
        const attempt = previousFailures(message.headers, queue.name) + 1;
        const context = { err, queue: queue.name, attempt };

        if (attempt < (queue.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)) {
          logger.warn(context, 'Job failed, will retry');
          return ConsumerStatus.DROP; // dead-letters to q.retry
        }
        logger.error(context, 'Job failed permanently, moved to DLQ');
        await publish({ name: `${queue.name}.dlq` }, message.body as object);
        return ConsumerStatus.ACK;
      }
    },
  );
  consumer.on('error', err =>
    logger.error({ err, queue: queue.name }, 'Consumer error'),
  );
  consumers.push(consumer);
};

/** Waits for running jobs to finish, then disconnects. */
export const closeRabbit = async () => {
  await Promise.all(consumers.map(consumer => consumer.close()));
  await publisher?.close();
  await connection?.close();
};
