import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import { randomUUID } from 'crypto';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import globalErrorHandler from './app/middlewares/globalErrorHandler';
import notFoundRoute from './app/middlewares/notFoundRoute';
import { apiLimiter } from './app/middlewares/rateLimit';
import { StripeWebhookController } from './app/modules/subscription/subscription.webhook';
import config from './config';
import { isMongoReady } from './infra/mongo';
import { isRabbitReady } from './infra/rabbitmq';
import { isRedisReady } from './infra/redis';
import router from './routes';
import { logger } from './shared/logger';
import { UPLOAD_ROOT } from './shared/storage';

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', config.trust_proxy);

/* ---------------------------------- health -------------------------------- */

// Liveness never checks dependencies: restarting the app cannot fix them.
app.get('/health/live', (_req, res) => {
  res.json({ status: 'ok' });
});
app.get('/health/ready', (_req, res) => {
  const checks = {
    mongo: isMongoReady(),
    redis: isRedisReady(),
    rabbitmq: isRabbitReady(),
  };
  const ready = Object.values(checks).every(Boolean);
  res.status(ready ? 200 : 503).json({ ready, checks });
});

/* ------------------------------ cross-cutting ----------------------------- */

app.use(
  pinoHttp({
    logger,
    genReqId: (req, res) => {
      // Accept a proxy's id only if it is safe to write to logs and headers.
      const incoming = String(req.headers['x-request-id'] ?? '');
      const id = /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
      res.setHeader('x-request-id', id);
      return id;
    },
    customLogLevel: (_req, res, err) => {
      if (err || res.statusCode >= 500) return 'error';
      return res.statusCode >= 400 ? 'warn' : 'info';
    },
    serializers: {
      req: ({ id, method, url, remoteAddress }) => ({
        id,
        method,
        // No query string: it can hold phone numbers and emails.
        path: String(url).split('?')[0],
        remoteAddress,
      }),
      res: ({ statusCode }) => ({ statusCode }),
    },
  }),
);
app.use(helmet());
app.use(cors({ origin: config.cors_origins, credentials: true }));

/* ---------------------------------- routes -------------------------------- */

// Must come before express.json(): the signature covers the raw bytes.
app.post(
  ['/subscription', '/api/v1/subscriptions/webhook'],
  express.raw({ type: 'application/json', limit: '1mb' }),
  StripeWebhookController.handleWebhook,
);

app.use(compression());
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(cookieParser());

// File names are random UUIDs and never reused, so they can be cached forever.
app.use(
  express.static(UPLOAD_ROOT, {
    index: false,
    immutable: true,
    maxAge: '365d',
    setHeaders: res => {
      // Other origins (the frontend) must be able to embed these files.
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    },
  }),
);

app.get('/', (_req, res) => {
  res.json({ success: true, message: 'Server is running' });
});

app.use('/api/v1', apiLimiter, router);

app.use(notFoundRoute);
app.use(globalErrorHandler);

export default app;
