import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

dotenv.config({ path: path.join(process.cwd(), '.env'), quiet: true });

const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86400 } as const;

/** "15m", "30d" ... parsed to seconds. */
const duration = (fallback: string) =>
  z
    .string()
    .regex(/^\d+[smhd]$/, 'Use a duration such as 15m, 12h or 30d')
    .default(fallback)
    .transform(value => {
      const unit = value.slice(-1) as keyof typeof UNIT_SECONDS;
      return Number(value.slice(0, -1)) * UNIT_SECONDS[unit];
    });

const csv = z
  .string()
  .default('')
  .transform(value =>
    value
      .split(',')
      .map(item => item.trim())
      .filter(Boolean),
  );

const bool = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform(value => value === 'true');

const int = (fallback: number) =>
  z.coerce.number().int().positive().default(fallback);

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    APP_NAME: z.string().min(1).default('abdul-satter'),
    HOST: z.string().default('0.0.0.0'),
    PORT: int(5000),
    LOG_LEVEL: z
      .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
      .default('info'),
    // Number of reverse proxies in front of the app (0 = none).
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    CORS_ORIGINS: csv,

    DATABASE_URL: z.string().min(1),
    MONGO_MAX_POOL_SIZE: int(20),
    REDIS_URL: z.string().default('redis://localhost:6379'),
    RABBITMQ_URL: z.string().default('amqp://guest:guest@localhost:5672'),

    BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
    JWT_SECRET: z.string().min(16),
    JWT_EXPIRE_IN: duration('15m'),
    JWT_REFRESH_SECRET: z.string().min(16),
    JWT_REFRESH_EXPIRES_IN: duration('30d'),
    COOKIE_SAME_SITE: z.enum(['strict', 'lax', 'none']).default('lax'),

    RATE_LIMIT_PER_MINUTE: int(300),
    RATE_LIMIT_AUTH_PER_15_MIN: int(50),

    EMAIL_FROM: z.string().min(1),
    EMAIL_USER: z.string().default(''),
    EMAIL_PASS: z.string().default(''),
    EMAIL_HOST: z.string().min(1),
    EMAIL_PORT: int(587),

    ADMIN_EMAIL: z.email(),
    ADMIN_PASSWORD: z.string().min(8),

    GOOGLE_CLIENT_IDS: csv,
    APPLE_CLIENT_IDS: csv,
    FACEBOOK_APP_ID: z.string().default(''),
    FACEBOOK_APP_SECRET: z.string().default(''),

    STRIPE_SECRET_KEY: z.string().min(1),
    STRIPE_WEBHOOK_SECRET: z.string().min(1),
    STRIPE_PRICE_ID: z.string().min(1),
    FRONTEND_URL: z.url().default('http://localhost:3000'),
    STRIPE_SUCCESS_URL: z.url().optional(),
    STRIPE_CANCEL_URL: z.url().optional(),

    SUBSCRIPTION_MONITOR_SCHEDULE: z.string().default('0 */6 * * *'),
    PAST_DUE_GRACE_DAYS: int(7),
    RUN_CRON: bool('true'),
    // Part of the queue definition: delete the *.retry queues to change it.
    JOB_RETRY_DELAY_MS: int(30_000),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;

    const reject = (key: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [key], message });

    for (const key of ['JWT_SECRET', 'JWT_REFRESH_SECRET'] as const) {
      if (env[key].length < 32 || env[key].includes('change-this')) {
        reject(key, 'Use a random secret of at least 32 characters');
      }
    }
    if (env.JWT_SECRET === env.JWT_REFRESH_SECRET) {
      reject('JWT_REFRESH_SECRET', 'Must differ from JWT_SECRET');
    }
    if (env.BCRYPT_SALT_ROUNDS < 10) {
      reject('BCRYPT_SALT_ROUNDS', 'Use at least 10 in production');
    }
    for (const key of ['REDIS_URL', 'RABBITMQ_URL'] as const) {
      if (!process.env[key]) reject(key, 'Required in production');
    }
  });

/** Treat `KEY=` in a .env file the same as a missing key. */
const definedEnv = Object.fromEntries(
  Object.entries(process.env).filter(([, value]) => value !== ''),
);

const parsed = envSchema.safeParse(definedEnv);

if (!parsed.success) {
  // Reports names and reasons only, never the values.
  const details = parsed.error.issues
    .map(issue => `  - ${issue.path.join('.')}: ${issue.message}`)
    .join('\n');
  throw new Error(`Invalid environment configuration:\n${details}`);
}

const env = parsed.data;

const config = {
  node_env: env.NODE_ENV,
  is_production: env.NODE_ENV === 'production',
  app_name: env.APP_NAME,
  host: env.HOST,
  port: env.PORT,
  log_level: env.LOG_LEVEL,
  trust_proxy: env.TRUST_PROXY,
  cors_origins: env.CORS_ORIGINS.length ? env.CORS_ORIGINS : [env.FRONTEND_URL],

  database_url: env.DATABASE_URL,
  mongo_max_pool_size: env.MONGO_MAX_POOL_SIZE,
  redis_url: env.REDIS_URL,
  rabbitmq_url: env.RABBITMQ_URL,

  bcrypt_salt_rounds: env.BCRYPT_SALT_ROUNDS,
  jwt: {
    access_secret: env.JWT_SECRET,
    access_ttl_seconds: env.JWT_EXPIRE_IN,
    refresh_secret: env.JWT_REFRESH_SECRET,
    refresh_ttl_seconds: env.JWT_REFRESH_EXPIRES_IN,
  },
  cookie_same_site: env.COOKIE_SAME_SITE,
  rate_limit: {
    per_minute: env.RATE_LIMIT_PER_MINUTE,
    auth_per_15_min: env.RATE_LIMIT_AUTH_PER_15_MIN,
  },

  email: {
    from: env.EMAIL_FROM,
    user: env.EMAIL_USER,
    pass: env.EMAIL_PASS,
    host: env.EMAIL_HOST,
    port: env.EMAIL_PORT,
  },
  admin: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD },

  social: {
    google_client_ids: env.GOOGLE_CLIENT_IDS,
    apple_client_ids: env.APPLE_CLIENT_IDS,
    facebook_app_id: env.FACEBOOK_APP_ID,
    facebook_app_secret: env.FACEBOOK_APP_SECRET,
  },

  stripe: {
    secret_key: env.STRIPE_SECRET_KEY,
    webhook_secret: env.STRIPE_WEBHOOK_SECRET,
    price_id: env.STRIPE_PRICE_ID,
    success_url: env.STRIPE_SUCCESS_URL ?? `${env.FRONTEND_URL}/success`,
    cancel_url: env.STRIPE_CANCEL_URL ?? `${env.FRONTEND_URL}/cancel`,
  },
  subscription: {
    monitor_schedule: env.SUBSCRIPTION_MONITOR_SCHEDULE,
    past_due_grace_days: env.PAST_DUE_GRACE_DAYS,
  },
  run_cron: env.RUN_CRON,
  job_retry_delay_ms: env.JOB_RETRY_DELAY_MS,
};

export default config;
