import mongoose from 'mongoose';
import config from '../config';
import { logger } from '../shared/logger';

// Query-selector injection defence in depth. Code that needs an operator such
// as $in must wrap it in mongoose.trusted().
mongoose.set('sanitizeFilter', true);
// A misspelled filter field must fail, not silently match every document.
mongoose.set('strictQuery', 'throw');

export const connectMongo = async () => {
  mongoose.connection.on('disconnected', () =>
    logger.warn('MongoDB disconnected'),
  );
  mongoose.connection.on('error', err =>
    logger.error({ err }, 'MongoDB error'),
  );

  await mongoose.connect(config.database_url, {
    maxPoolSize: config.mongo_max_pool_size,
    serverSelectionTimeoutMS: 10_000,
    // In production indexes are created by `npm run db:setup`, not on boot.
    autoIndex: !config.is_production,
  });
  logger.info('MongoDB connected');
};

export const isMongoReady = () =>
  mongoose.connection.readyState === mongoose.ConnectionStates.connected;

export const closeMongo = () => mongoose.disconnect();
