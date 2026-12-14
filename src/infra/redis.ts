import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import config from '../config';
import { logger } from '../shared/logger';

const PREFIX = `${config.app_name}:`;

/** Builds a namespaced key so several apps can share one Redis. */
export const redisKey = (...parts: string[]) => PREFIX + parts.join(':');

export const redis = new Redis(config.redis_url, {
  lazyConnect: true,
  // Fail requests quickly during an outage instead of queueing them forever.
  maxRetriesPerRequest: 2,
  commandTimeout: 3_000,
  retryStrategy: attempt => Math.min(attempt * 200, 5_000),
  // The Socket.IO and rate-limit adapters are built against RESP2 replies.
  protocol: 2,
});

redis.on('error', err => logger.error({ err }, 'Redis error'));
redis.on('ready', () => logger.info('Redis connected'));

export const connectRedis = async () => {
  // Another module may already have triggered the lazy connection.
  if (redis.status === 'wait') await redis.connect();
  await redis.ping();
};

export const isRedisReady = () => redis.status === 'ready';

export const closeRedis = async () => {
  if (redis.status !== 'end') await redis.quit();
};

const RELEASE_LOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

/**
 * Runs `task` only if no other process holds the lock. Returns false if it was
 * held. This avoids duplicate work; it is not a correctness guarantee, because
 * the lock can expire during a very long task. Keep the task idempotent.
 */
export const withLock = async (
  name: string,
  ttlMs: number,
  task: () => Promise<void>,
): Promise<boolean> => {
  const key = redisKey('lock', name);
  const owner = randomUUID();
  if ((await redis.set(key, owner, 'PX', ttlMs, 'NX')) !== 'OK') return false;

  try {
    await task();
  } finally {
    await redis
      .eval(RELEASE_LOCK, 1, key, owner)
      .catch(err => logger.error({ err, name }, 'Failed to release lock'));
  }
  return true;
};
