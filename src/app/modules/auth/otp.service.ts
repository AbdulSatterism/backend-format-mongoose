import { createHash, createHmac, randomBytes, randomInt } from 'crypto';
import config from '../../../config';
import { redis, redisKey } from '../../../infra/redis';
import { enqueueEmail } from '../../../jobs/email.job';
import { emailTemplate } from '../../../shared/emailTemplate';

/** `verify` confirms a new account; `reset` allows choosing a new password. */
export type OtpPurpose = 'verify' | 'reset';

const CODE_TTL_MINUTES = 10;
const RESEND_COOLDOWN_SECONDS = 60;
const HOUR = 3600;
const MAX_CODES_PER_HOUR = 5;
/** Per client, so that a stranger cannot easily lock the owner out... */
const MAX_FAILURES_PER_CLIENT = 10;
/** ...and per email, so that many clients together cannot guess the code. */
const MAX_FAILURES_PER_EMAIL = 50;
const RESET_TOKEN_TTL_SECONDS = 15 * 60;

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/** Keyed hash: a leaked Redis dump does not reveal the 6-digit codes. */
const hashCode = (email: string, code: string) =>
  createHmac('sha256', config.jwt.access_secret)
    .update(`otp:${email}:${code}`)
    .digest('hex');

const otpKey = (kind: string, email: string) =>
  redisKey('otp', kind, sha256(email));

/**
 * Emails a fresh code and invalidates the previous one. Returns false, without
 * sending, while the cooldown or the hourly cap applies. Callers that answer the
 * same for unknown accounts must not reveal which of these happened.
 */
export const sendOtp = async (
  user: { email: string; name?: string },
  purpose: OtpPurpose,
): Promise<boolean> => {
  const { email, name } = user;
  const cooldownKey = otpKey('cooldown', email);

  const allowed = await redis.set(
    cooldownKey,
    '1',
    'EX',
    RESEND_COOLDOWN_SECONDS,
    'NX',
  );
  if (!allowed) return false;

  const sentKey = otpKey('sent', email);
  const sent = await redis.incr(sentKey);
  if (sent === 1) await redis.expire(sentKey, HOUR);
  if (sent > MAX_CODES_PER_HOUR) return false;

  const otp = String(randomInt(100_000, 1_000_000));
  const codeKey = otpKey('code', email);
  await redis
    .multi()
    .hset(codeKey, { hash: hashCode(email, otp), purpose })
    .expire(codeKey, CODE_TTL_MINUTES * 60)
    .exec();

  const values = { name, email, otp, minutes: CODE_TTL_MINUTES };
  try {
    await enqueueEmail(
      purpose === 'verify'
        ? emailTemplate.createAccount(values)
        : emailTemplate.resetPassword(values),
    );
  } catch (err) {
    await redis.del(cooldownKey, codeKey); // allow an immediate retry
    throw err;
  }
  return true;
};

/**
 * Checks and consumes the code atomically. Failures are counted per email, not
 * per code, so requesting a new code does not buy more guesses.
 */
const CONSUME = `
if tonumber(redis.call('GET', KEYS[2]) or '0') >= tonumber(ARGV[2]) then return '' end
if tonumber(redis.call('GET', KEYS[3]) or '0') >= tonumber(ARGV[3]) then return '' end
if redis.call('HGET', KEYS[1], 'hash') == ARGV[1] then
  local purpose = redis.call('HGET', KEYS[1], 'purpose')
  redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
  return purpose
end
for i = 2, 3 do
  if redis.call('INCR', KEYS[i]) == 1 then redis.call('EXPIRE', KEYS[i], ARGV[4]) end
end
return ''`;

/** Returns what the code was issued for, or null if it is not valid. */
export const consumeOtp = async (
  email: string,
  code: string,
  client: string,
): Promise<OtpPurpose | null> => {
  const purpose = await redis.eval(
    CONSUME,
    3,
    otpKey('code', email),
    otpKey('failures', `${email}:${client}`),
    otpKey('failures', email),
    hashCode(email, code),
    MAX_FAILURES_PER_CLIENT,
    MAX_FAILURES_PER_EMAIL,
    HOUR,
  );
  return (purpose as OtpPurpose | '') || null;
};

const resetKey = (token: string) => redisKey('password-reset', sha256(token));

export const createResetToken = async (userId: string): Promise<string> => {
  const token = randomBytes(32).toString('base64url');
  await redis.set(resetKey(token), userId, 'EX', RESET_TOKEN_TTL_SECONDS);
  return token;
};

/** Single use: returns the user id and deletes the token. */
export const consumeResetToken = (token: string) =>
  redis.getdel(resetKey(token));
