import statusCodes from 'http-status-codes';
import { HydratedDocument, trusted } from 'mongoose';
import { logger } from '../../../shared/logger';
import { deleteFile } from '../../../shared/storage';
import { ListQuery, paginate } from '../../builder/paginate';
import AppError from '../../errors/AppError';
import { sendOtp } from '../auth/otp.service';
import type { IUser } from './user.interface';
import { User } from './user.model';

/** Fields that an admin sees in lists. */
const ADMIN_FIELDS =
  'name email phone role gender image verified is_deleted created_at updated_at subscription';
/** Fields that any logged-in user may see about someone else. */
const PUBLIC_FIELDS = 'name image';

/**
 * Signing up again replaces an unverified account's credentials. Otherwise an
 * attacker could register someone's email first, wait for the owner to verify
 * it, and then log in with the password they chose.
 *
 * The password changes only together with a new code, which invalidates the
 * previous code. So a code always confirms the password it was sent for.
 */
const restartSignup = async (
  user: HydratedDocument<IUser>,
  payload: Pick<IUser, 'email' | 'password' | 'name'>,
) => {
  if (!(await sendOtp(user, 'verify'))) {
    throw new AppError(
      statusCodes.TOO_MANY_REQUESTS,
      'We already sent a code to this email. Please wait before trying again',
    );
  }
  user.set({
    ...payload,
    google_id: undefined,
    facebook_id: undefined,
    apple_id: undefined,
  });
  await user.save();
};

const createUser = async (
  payload: Pick<IUser, 'email' | 'password' | 'name'>,
) => {
  const existing = await User.findOne({ email: payload.email });
  if (existing?.verified || existing?.is_deleted) {
    throw new AppError(statusCodes.CONFLICT, 'Email already used');
  }
  if (existing) return restartSignup(existing, payload);

  const user = await User.create(payload);

  // The account exists now. If the queue is down, the user can still ask for
  // a new code, so do not fail the signup.
  await sendOtp(user, 'verify').catch(err =>
    logger.error({ err, userId: user._id }, 'Could not send signup code'),
  );
};

const getAllUsers = (query: ListQuery) =>
  paginate(User, query, {
    searchable: ['name', 'email'],
    select: ADMIN_FIELDS,
  });

const getUserById = async (id: string) => {
  const user = await User.findById(id);
  if (!user) throw new AppError(statusCodes.NOT_FOUND, "User doesn't exist!");
  return user;
};

const updateProfile = async (
  userId: string,
  changes: Partial<Pick<IUser, 'name' | 'phone' | 'gender' | 'image'>>,
) => {
  const user = await getUserById(userId);
  if (user.is_deleted) {
    throw new AppError(
      statusCodes.BAD_REQUEST,
      'Your account has been deleted',
    );
  }
  if (!user.verified) {
    throw new AppError(
      statusCodes.BAD_REQUEST,
      'Please verify your account first',
    );
  }

  const previousImage = user.image;
  user.set(changes);
  await user.save();
  if (changes.image) await deleteFile(previousImage);
  return user;
};

/** Exact match only, so the endpoint cannot be used to list phone numbers. */
const searchByPhone = (phone: string, userId: string) =>
  User.find({
    phone,
    _id: trusted({ $ne: userId }),
    is_deleted: trusted({ $ne: true }),
  })
    .select(PUBLIC_FIELDS)
    .limit(10)
    .lean();

export const UserService = {
  createUser,
  getAllUsers,
  getUserById,
  updateProfile,
  searchByPhone,
};
