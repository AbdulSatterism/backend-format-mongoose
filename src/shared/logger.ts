import pino from 'pino';
import config from '../config';

/**
 * Structured JSON logs on stdout (pretty-printed in development).
 * Usage: logger.info({ userId }, 'message') / logger.error({ err }, 'message')
 */
export const logger = pino({
  name: config.app_name,
  level: config.log_level,
  serializers: {
    err: (err: Error) => {
      const safe = pino.stdSerializers.err(err);
      // Stripe errors carry whole request bodies in these properties.
      for (const key of ['payload', 'header', 'raw']) delete safe[key];
      return safe;
    },
  },
  redact: {
    paths: [
      'password',
      '*.password',
      'token',
      '*.token',
      'access_token',
      '*.access_token',
      'refresh_token',
      '*.refresh_token',
      'one_time_code',
      '*.one_time_code',
      'req.headers.authorization',
      'req.headers.cookie',
    ],
    censor: '[REDACTED]',
  },
  transport:
    config.node_env === 'development'
      ? { target: 'pino-pretty', options: { singleLine: true } }
      : undefined,
});
