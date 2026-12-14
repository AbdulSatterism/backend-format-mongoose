import { randomUUID } from 'crypto';
import statusCodes from 'http-status-codes';
import jwt from 'jsonwebtoken';
import type { Types } from 'mongoose';
import config from '../../../config';
import type { USER_ROLES } from '../../../enums/user';
import { redis, redisKey } from '../../../infra/redis';
import AppError from '../../errors/AppError';

/**
 * A login creates one session in Redis. Access and refresh tokens carry its id
 * (`sid`), so deleting the session revokes both immediately.
 *
 * Refresh tokens are single-use. Presenting an old one means that it leaked, so
 * the whole session is revoked. A session ends `refresh_ttl_seconds` after
 * login; refreshing does not extend it.
 */
export interface AuthUser {
  id: string;
  role: USER_ROLES;
  sid: string;
}

interface SessionOwner {
  _id: Types.ObjectId;
  role: USER_ROLES;
}

/** Parallel refreshes (two tabs, a retried request) are not theft. */
const REUSE_GRACE_SECONDS = 10;
const ALGORITHM = 'HS256';

const sessionKey = (sid: string) => redisKey('session', sid);
const userSessionsKey = (userId: string) => redisKey('user-sessions', userId);

const unauthorized = () =>
  new AppError(statusCodes.UNAUTHORIZED, 'Invalid or expired token');

const signAccess = (user: SessionOwner, sid: string) =>
  jwt.sign(
    { id: String(user._id), role: user.role, sid, typ: 'access' },
    config.jwt.access_secret,
    { algorithm: ALGORITHM, expiresIn: config.jwt.access_ttl_seconds },
  );

const signRefresh = (
  userId: string,
  sid: string,
  jti: string,
  expiresIn: number,
) =>
  jwt.sign(
    { id: userId, sid, jti, typ: 'refresh' },
    config.jwt.refresh_secret,
    { algorithm: ALGORITHM, expiresIn },
  );

const verify = (token: string, secret: string, typ: 'access' | 'refresh') => {
  try {
    const payload = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
    if (typeof payload !== 'string' && payload.typ === typ) return payload;
  } catch {
    // Same answer for every reason: malformed, expired or wrong signature.
  }
  throw unauthorized();
};

export const createSession = async (user: SessionOwner) => {
  const userId = String(user._id);
  const sid = randomUUID();
  const jti = randomUUID();
  const ttl = config.jwt.refresh_ttl_seconds;

  await redis
    .multi()
    .hset(sessionKey(sid), { userId, jti, previous: '', rotatedAt: 0 })
    .expire(sessionKey(sid), ttl)
    .sadd(userSessionsKey(userId), sid)
    .expire(userSessionsKey(userId), ttl)
    .exec();

  return {
    access_token: signAccess(user, sid),
    refresh_token: signRefresh(userId, sid, jti, ttl),
  };
};

export const authenticateToken = async (token: string): Promise<AuthUser> => {
  const payload = verify(token, config.jwt.access_secret, 'access');
  const owner = await redis.hget(sessionKey(payload.sid), 'userId');
  if (owner !== payload.id) throw unauthorized();
  return { id: payload.id, role: payload.role, sid: payload.sid };
};

/** Atomic, so that two concurrent refreshes cannot both rotate. */
const ROTATE = `
local s = redis.call('HMGET', KEYS[1], 'jti', 'previous', 'rotatedAt')
if not s[1] then return {'gone'} end
local now = tonumber(redis.call('TIME')[1])
if s[1] == ARGV[1] then
  redis.call('HSET', KEYS[1], 'jti', ARGV[2], 'previous', ARGV[1], 'rotatedAt', now)
  return {'ok', ARGV[2], redis.call('TTL', KEYS[1])}
end
if s[2] == ARGV[1] and now - tonumber(s[3]) <= tonumber(ARGV[3]) then
  return {'ok', s[1], redis.call('TTL', KEYS[1])}
end
redis.call('DEL', KEYS[1])
return {'reused'}`;

/**
 * Exchanges a refresh token for new tokens. `loadUser` supplies the current
 * role, and returns null if the account may no longer log in.
 */
export const rotateSession = async (
  refreshToken: string,
  loadUser: (userId: string) => Promise<SessionOwner | null>,
) => {
  const payload = verify(refreshToken, config.jwt.refresh_secret, 'refresh');
  const [result, jti, ttl] = (await redis.eval(
    ROTATE,
    1,
    sessionKey(payload.sid),
    String(payload.jti),
    randomUUID(),
    REUSE_GRACE_SECONDS,
  )) as [string, string?, number?];

  if (result !== 'ok' || !jti || !ttl || ttl <= 0) throw unauthorized();

  const user = await loadUser(payload.id);
  if (!user) {
    await revokeSession(payload.id, payload.sid);
    throw unauthorized();
  }
  return {
    access_token: signAccess(user, payload.sid),
    refresh_token: signRefresh(payload.id, payload.sid, jti, ttl),
    refresh_ttl_seconds: ttl,
  };
};

export const revokeSession = async (userId: string, sid: string) => {
  await redis
    .multi()
    .del(sessionKey(sid))
    .srem(userSessionsKey(userId), sid)
    .exec();
};

/** Revokes every session of a user, optionally keeping the current one. */
export const revokeAllSessions = async (userId: string, exceptSid?: string) => {
  const sids = await redis.smembers(userSessionsKey(userId));
  const revoked = sids.filter(sid => sid !== exceptSid);
  if (!revoked.length) return;
  await redis
    .multi()
    .del(...revoked.map(sessionKey))
    .srem(userSessionsKey(userId), ...revoked)
    .exec();
};
