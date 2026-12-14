import { User } from './app/modules/user/user.model';
import config from './config';
import { USER_ROLES } from './enums/user';
import { closeMongo, connectMongo } from './infra/mongo';
import { logger } from './shared/logger';

/**
 * One-off step, run before each release (`npm run db:setup`): creates missing
 * indexes and the first admin. Safe to repeat, and never drops an index.
 */
const setup = async () => {
  await connectMongo();

  // Fails if the collection already has duplicate emails. Merge those first.
  await User.createIndexes();

  if (await User.exists({ role: USER_ROLES.ADMIN })) {
    logger.info('Admin already exists');
  } else {
    await User.create({
      name: 'Admin',
      role: USER_ROLES.ADMIN,
      email: config.admin.email,
      password: config.admin.password,
      verified: true,
    });
    logger.info('Admin created');
  }
  await closeMongo();
};

setup().catch(err => {
  logger.fatal({ err }, 'Database setup failed');
  process.exit(1);
});
