import mongoose from 'mongoose';
import request from 'supertest';
import app from '../src/app';
import { User } from '../src/app/modules/user/user.model';
import { USER_ROLES } from '../src/enums/user';
import { connectMongo } from '../src/infra/mongo';
import { connectRedis, redis } from '../src/infra/redis';

export const api = request(app);
export const PASSWORD = 'correct-password';

export const connect = async () => {
  await Promise.all([connectMongo(), connectRedis()]);
  await User.init();
};

export const reset = async () => {
  await User.deleteMany({});
  // Only our own keys, and not the rate limiter's loaded scripts.
  const keys = await redis.keys('*');
  if (keys.length) await redis.del(keys);
};

export const disconnect = async () => {
  await mongoose.disconnect();
  await redis.quit();
};

export const createUser = (overrides: Record<string, unknown> = {}) =>
  User.create({
    email: 'user@example.com',
    password: PASSWORD,
    verified: true,
    role: USER_ROLES.USER,
    ...overrides,
  });

export const login = async (
  email = 'user@example.com',
  password = PASSWORD,
) => {
  const res = await api.post('/api/v1/auth/login').send({ email, password });
  return res.body.data as { access_token: string; refresh_token: string };
};

export const bearer = (token: string) => `Bearer ${token}`;
