import { createHash } from 'crypto';
import { Request } from 'express';
import { ipKeyGenerator, Options, rateLimit } from 'express-rate-limit';
import statusCodes from 'http-status-codes';
import { RedisReply, RedisStore } from 'rate-limit-redis';
import config from '../../config';
import { redis, redisKey } from '../../infra/redis';
import AppError from '../errors/AppError';

const MINUTE = 60_000;

/** Counters live in Redis, so the limits hold across every API replica. */
const createLimiter = (name: string, options: Partial<Options>) =>
  rateLimit({
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new RedisStore({
      prefix: redisKey('rate', name, ''),
      sendCommand: (command: string, ...args: string[]) =>
        redis.call(command, ...args) as Promise<RedisReply>,
    }),
    handler: (_req, _res, next) =>
      next(
        new AppError(
          statusCodes.TOO_MANY_REQUESTS,
          'Too many requests, please try again later',
        ),
      ),
    ...options,
  });

/** IPv6 clients own a whole subnet, so that is what identifies them. */
export const clientIp = (req: Request) => ipKeyGenerator(req.ip ?? '');

/** Whole API. Stays open if Redis is down: availability matters more here. */
export const apiLimiter = createLimiter('api', {
  windowMs: MINUTE,
  limit: config.rate_limit.per_minute,
  passOnStoreError: true,
});

/** Credential and OTP endpoints. Fails closed if Redis is down. */
export const authLimiter = createLimiter('auth', {
  windowMs: 15 * MINUTE,
  limit: config.rate_limit.auth_per_15_min,
});

/** Failed logins per client and account, against password guessing. */
export const loginLimiter = createLimiter('login', {
  windowMs: 15 * MINUTE,
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: req => {
    const email = String(req.body?.email ?? '')
      .trim()
      .toLowerCase();
    const account = createHash('sha256').update(email).digest('hex');
    return `${clientIp(req)}:${account}`;
  },
});
