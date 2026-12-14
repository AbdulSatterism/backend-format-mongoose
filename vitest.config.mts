import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    fileParallelism: false, // the files share one database
    testTimeout: 20_000,
    hookTimeout: 30_000,
    // These win over .env, because dotenv never overrides existing variables.
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'mongodb://localhost:27117/test',
      REDIS_URL: 'redis://localhost:6479',
      RABBITMQ_URL: 'amqp://guest:guest@localhost:5772',
      JOB_RETRY_DELAY_MS: '200',
      BCRYPT_SALT_ROUNDS: '4',
      JWT_SECRET: 'test-access-secret-test-access-secret',
      JWT_REFRESH_SECRET: 'test-refresh-secret-test-refresh-secret',
      JWT_EXPIRE_IN: '15m',
      JWT_REFRESH_EXPIRES_IN: '30d',
      RATE_LIMIT_AUTH_PER_15_MIN: '1000',
      RATE_LIMIT_PER_MINUTE: '10000',
      CORS_ORIGINS: 'http://localhost:3000',
      EMAIL_HOST: 'localhost',
      EMAIL_FROM: 'test@example.com',
      EMAIL_USER: '',
      EMAIL_PASS: '',
      ADMIN_EMAIL: 'admin@example.com',
      ADMIN_PASSWORD: 'admin-password',
      GOOGLE_CLIENT_IDS: 'test-google-client',
      APPLE_CLIENT_IDS: '',
      FACEBOOK_APP_ID: '',
      FACEBOOK_APP_SECRET: '',
      STRIPE_SECRET_KEY: 'sk_test_fake',
      STRIPE_WEBHOOK_SECRET: 'whsec_test_fake',
      STRIPE_PRICE_ID: 'price_fake',
    },
  },
});
