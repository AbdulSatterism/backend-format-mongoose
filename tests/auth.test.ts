import { OAuth2Client } from 'google-auth-library';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { consumeOtp } from '../src/app/modules/auth/otp.service';
import { User } from '../src/app/modules/user/user.model';
import { redis } from '../src/infra/redis';
import type { EmailMessage } from '../src/shared/email';
import {
  api,
  bearer,
  connect,
  createUser,
  disconnect,
  login,
  PASSWORD,
  reset,
} from './helpers';

const sent: EmailMessage[] = [];
vi.mock('../src/jobs/email.job', () => ({
  enqueueEmail: (message: EmailMessage) => {
    sent.push(message);
    return Promise.resolve();
  },
}));
const lastCode = () => /\b\d{6}\b/.exec(sent.at(-1)!.html)![0];

const EMAIL = 'user@example.com';
const post = (path: string, body: object = {}, token?: string) => {
  const req = api.post(`/api/v1${path}`).send(body);
  return token ? req.set('Authorization', bearer(token)) : req;
};
const profile = (token: string) =>
  api.get('/api/v1/user/profile').set('Authorization', bearer(token));

beforeAll(connect);
beforeEach(async () => {
  sent.length = 0;
  vi.restoreAllMocks();
  await reset();
});
afterAll(disconnect);

describe('login', () => {
  it('rejects a wrong password', async () => {
    await createUser();
    const res = await post('/auth/login', { email: EMAIL, password: 'wrong' });
    expect(res.status).toBe(401);
    expect(res.body.data).toBeUndefined();
  });

  it('answers the same for an unknown account', async () => {
    await createUser();
    const wrong = await post('/auth/login', { email: EMAIL, password: 'x' });
    const unknown = await post('/auth/login', {
      email: 'a@b.co',
      password: 'x',
    });
    expect(unknown.status).toBe(wrong.status);
    expect(unknown.body.message).toBe(wrong.body.message);
  });

  it('returns tokens and an HTTP-only cookie, never the password', async () => {
    await createUser();
    const res = await post('/auth/login', {
      email: 'USER@example.com',
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.user.password).toBeUndefined();
    expect(res.headers['set-cookie'][0]).toContain('HttpOnly');
    expect((await profile(res.body.data.access_token)).status).toBe(200);
  });

  it('rejects unverified and deleted users', async () => {
    await createUser({ verified: false });
    await createUser({ email: 'gone@example.com', is_deleted: true });
    const body = (email: string) => ({ email, password: PASSWORD });
    expect((await post('/auth/login', body(EMAIL))).status).toBe(403);
    expect((await post('/auth/login', body('gone@example.com'))).status).toBe(
      401,
    );
  });

  it('blocks password guessing after 10 failures', async () => {
    await createUser();
    for (let i = 0; i < 10; i++) {
      await post('/auth/login', { email: EMAIL, password: 'wrong' });
    }
    const res = await post('/auth/login', { email: EMAIL, password: PASSWORD });
    expect(res.status).toBe(429);
  });

  it('rejects operator objects in place of strings', async () => {
    await createUser();
    const res = await post('/auth/login', {
      email: { $ne: null },
      password: { $ne: null },
    });
    expect(res.status).toBe(400);
  });
});

describe('signup', () => {
  it('ignores privileged fields and verifies by code', async () => {
    const res = await post('/user/create-user', {
      email: EMAIL,
      password: PASSWORD,
      role: 'ADMIN',
      verified: true,
    });
    expect(res.status).toBe(200);
    expect(await User.findOne({ email: EMAIL })).toMatchObject({
      role: 'USER',
      verified: false,
    });

    const verified = await post('/auth/verify-email', {
      email: EMAIL,
      one_time_code: Number(lastCode()),
    });
    expect(verified.status).toBe(200);
    expect((await profile(verified.body.data.access_token)).status).toBe(200);
  });

  it('rejects a duplicate email', async () => {
    await createUser();
    const res = await post('/user/create-user', {
      email: EMAIL,
      password: PASSWORD,
    });
    expect(res.status).toBe(409);
  });

  it('stops accepting codes after 10 failures, even the right one', async () => {
    await post('/user/create-user', { email: EMAIL, password: PASSWORD });
    const code = lastCode();
    const wrong = code === '123456' ? '654321' : '123456';
    for (let i = 0; i < 10; i++) {
      await post('/auth/verify-email', { email: EMAIL, one_time_code: wrong });
    }
    const res = await post('/auth/verify-email', {
      email: EMAIL,
      one_time_code: code,
    });
    expect(res.status).toBe(400);
  });
});

describe('pre-registration takeover', () => {
  it('signing up again replaces the password chosen by someone else', async () => {
    await post('/user/create-user', {
      email: EMAIL,
      password: 'attacker-pass',
    });
    const oldCode = lastCode();

    // Too soon for another code, so nothing may change.
    const body = { email: EMAIL, password: PASSWORD };
    expect((await post('/user/create-user', body)).status).toBe(429);

    await redis.del(await redis.keys('*:otp:cooldown:*'));
    expect((await post('/user/create-user', body)).status).toBe(200);
    const verify = (one_time_code: string) =>
      post('/auth/verify-email', { email: EMAIL, one_time_code });
    expect((await verify(oldCode)).status).toBe(400);
    expect((await verify(lastCode())).status).toBe(200);

    expect(await login(EMAIL, 'attacker-pass')).toBeUndefined();
    expect(await login(EMAIL, PASSWORD)).toBeDefined();
  });

  it('a reset unlinks providers from an unverified account', async () => {
    await createUser({ verified: false, facebook_id: 'attacker' });
    await post('/auth/forgot-password', { email: EMAIL });
    const { body } = await post('/auth/verify-email', {
      email: EMAIL,
      one_time_code: lastCode(),
    });
    await post(
      '/auth/reset-password',
      { newPassword: 'another-password' },
      body.data.reset_token,
    );
    const user = await User.findOne({ email: EMAIL });
    expect(user?.verified).toBe(true);
    expect(user?.facebook_id).toBeUndefined();
  });
});

it('wrong codes from one client do not lock out another', async () => {
  await post('/user/create-user', { email: EMAIL, password: PASSWORD });
  const code = lastCode();
  for (let i = 0; i < 12; i++) await consumeOtp(EMAIL, '000000', 'attacker');
  expect(await consumeOtp(EMAIL, code, 'attacker')).toBeNull();
  expect(await consumeOtp(EMAIL, code, 'owner')).toBe('verify');
});

describe('password reset', () => {
  it('changes the password once and ends all sessions', async () => {
    await createUser();
    const { access_token } = await login();

    await post('/auth/forgot-password', { email: EMAIL });
    const verified = await post('/auth/verify-email', {
      email: EMAIL,
      one_time_code: lastCode(),
    });
    const { reset_token, ...rest } = verified.body.data;
    expect(rest).toEqual({}); // a reset code must not log anyone in

    const body = { newPassword: 'another-password' };
    const reset = () => post('/auth/reset-password', body, reset_token);
    expect((await reset()).status).toBe(200);
    expect((await reset()).status).toBe(401);

    expect((await profile(access_token)).status).toBe(401);
    expect(await login(EMAIL, PASSWORD)).toBeUndefined();
    expect(await login(EMAIL, 'another-password')).toBeDefined();
  });

  it('does not reveal unknown emails', async () => {
    await createUser();
    const known = await post('/auth/forgot-password', { email: EMAIL });
    const unknown = await post('/auth/forgot-password', { email: 'a@b.co' });
    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
    expect(sent).toHaveLength(1);
  });
});

describe('sessions', () => {
  it('rotates refresh tokens and revokes the session on reuse', async () => {
    await createUser();
    const first = await login();
    const refresh = (token: string) => post('/auth/refresh-token', { token });

    const second = (await refresh(first.refresh_token)).body.data;
    expect(second.refresh_token).not.toBe(first.refresh_token);

    // Within the grace period a retry still works...
    expect((await refresh(first.refresh_token)).status).toBe(200);

    // ...after it, an old token means theft.
    const key = (await redis.keys('*:session:*'))[0];
    await redis.hset(key, 'rotatedAt', 1);
    expect((await refresh(first.refresh_token)).status).toBe(401);
    expect((await refresh(second.refresh_token)).status).toBe(401);
    expect((await profile(second.access_token)).status).toBe(401);
  });

  it('does not accept a refresh token as an access token', async () => {
    await createUser();
    expect((await profile((await login()).refresh_token)).status).toBe(401);
  });

  it('logout revokes the access token at once', async () => {
    await createUser();
    const { access_token } = await login();
    expect((await post('/auth/logout', {}, access_token)).status).toBe(200);
    expect((await profile(access_token)).status).toBe(401);
  });

  it('changing the password keeps only the current session', async () => {
    await createUser();
    const current = await login();
    const other = await login();
    const res = await post(
      '/auth/change-password',
      { currentPassword: PASSWORD, newPassword: 'another-password' },
      current.access_token,
    );
    expect(res.status).toBe(200);
    expect((await profile(current.access_token)).status).toBe(200);
    expect((await profile(other.access_token)).status).toBe(401);
  });
});

describe('Google login', () => {
  const googleSays = (payload: object) =>
    vi
      .spyOn(OAuth2Client.prototype, 'verifyIdToken')
      .mockImplementation(() => Promise.resolve({ getPayload: () => payload }));

  it('does not trust an email and uid from the client', async () => {
    await createUser();
    const res = await post('/auth/google-login', { email: EMAIL, uid: 'x' });
    expect(res.status).toBe(400);
  });

  it('rejects a forged token', async () => {
    const res = await post('/auth/google-login', { id_token: 'a.b.c' });
    expect(res.status).toBe(401);
  });

  it('drops the password of an unverified account that it takes over', async () => {
    await createUser({ verified: false }); // an attacker signed up first
    googleSays({ sub: 'g1', email: EMAIL, email_verified: true });
    const res = await post('/auth/google-login', { id_token: 'ok' });
    expect(res.status).toBe(200);
    expect(await login()).toBeUndefined();
  });

  it('gives no session until an unverified email is proven', async () => {
    googleSays({ sub: 'g1', email: EMAIL, email_verified: false });
    const res = await post('/auth/google-login', { id_token: 'ok' });
    expect(res.status).toBe(403);
    expect(sent).toHaveLength(1);
  });

  it('does not link to an account by an unverified email', async () => {
    await createUser();
    googleSays({ sub: 'g1', email: EMAIL, email_verified: false });
    const res = await post('/auth/google-login', { id_token: 'ok' });
    expect(res.status).toBe(409);
  });
});
