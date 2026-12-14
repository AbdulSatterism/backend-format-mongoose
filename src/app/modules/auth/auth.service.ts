import bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import statusCodes from 'http-status-codes';
import type { HydratedDocument } from 'mongoose';
import config from '../../../config';
import { USER_ROLES } from '../../../enums/user';
import { disconnectUser } from '../../../infra/socket';
import { saveImage } from '../../../shared/image';
import { logger } from '../../../shared/logger';
import { deleteFile } from '../../../shared/storage';
import AppError from '../../errors/AppError';
import { SubscriptionService } from '../subscription/subscription.services';
import type { IUser } from '../user/user.interface';
import { User } from '../user/user.model';
import { downloadImage, ProviderProfile } from './auth.lib';
import {
  consumeOtp,
  consumeResetToken,
  createResetToken,
  sendOtp,
} from './otp.service';
import {
  AuthUser,
  createSession,
  revokeAllSessions,
  rotateSession,
} from './session.service';

type UserDocument = HydratedDocument<IUser>;

/** Compared when the account has no password, so timing reveals nothing. */
const decoyHash = bcrypt.hash(randomUUID(), config.bcrypt_salt_rounds);

const openSession = async (user: UserDocument) => {
  const tokens = await createSession(user);
  return { user: user.toJSON(), ...tokens };
};

const revokeEverywhere = async (userId: string, exceptSid?: string) => {
  await revokeAllSessions(userId, exceptSid);
  disconnectUser(userId);
};

/**
 * Whoever linked a provider to an unverified account never proved that they own
 * its email. Call this when the real owner arrives by another route, or the
 * first person would keep access.
 */
const unlinkProviders = (user: UserDocument) => {
  user.google_id = undefined;
  user.facebook_id = undefined;
  user.apple_id = undefined;
};

const login = async (email: string, password: string) => {
  const user = await User.findOne({ email }).select('+password');
  const matches = await bcrypt.compare(
    password,
    user?.password ?? (await decoyHash),
  );
  if (!user?.password || !matches || user.is_deleted) {
    throw new AppError(
      statusCodes.UNAUTHORIZED,
      'Email or password is incorrect',
    );
  }
  if (!user.verified) {
    throw new AppError(
      statusCodes.FORBIDDEN,
      'Please verify your email before logging in',
    );
  }
  return openSession(user);
};

/** Silent when the account does not exist, so emails cannot be enumerated. */
const forgotPassword = async (email: string) => {
  const user = await User.findOne({ email });
  if (user && !user.is_deleted) await sendOtp(user, 'reset');
};

const resendVerification = async (email: string) => {
  const user = await User.findOne({ email });
  if (user && !user.is_deleted && !user.verified) await sendOtp(user, 'verify');
};

/**
 * One endpoint for both codes. A signup code logs the user in. A password-reset
 * code returns only a `reset_token`, which can do nothing but set a password.
 */
const verifyOtp = async (email: string, code: string, client: string) => {
  const purpose = await consumeOtp(email, code, client);
  const user = purpose && (await User.findOne({ email }));
  if (!user || user.is_deleted) {
    throw new AppError(statusCodes.BAD_REQUEST, 'Invalid or expired code');
  }

  if (purpose === 'reset') {
    return {
      message: 'Verification Successful',
      data: { reset_token: await createResetToken(String(user._id)) },
    };
  }

  user.verified = true;
  await user.save();
  return {
    message: 'Your email has been successfully verified.',
    data: await openSession(user),
  };
};

const resetPassword = async (resetToken: string, newPassword: string) => {
  const userId = await consumeResetToken(resetToken);
  const user = userId && (await User.findById(userId));
  if (!user || user.is_deleted) {
    throw new AppError(
      statusCodes.UNAUTHORIZED,
      'Invalid or expired reset token. Please request a new code',
    );
  }

  if (!user.verified) unlinkProviders(user);
  user.password = newPassword; // hashed by the model
  user.verified = true; // the emailed code proved ownership
  await user.save();
  await revokeEverywhere(String(user._id));
};

const changePassword = async (
  auth: AuthUser,
  currentPassword: string,
  newPassword: string,
) => {
  const user = await User.findById(auth.id).select('+password');
  if (!user) throw new AppError(statusCodes.NOT_FOUND, "User doesn't exist!");
  if (!user.password) {
    throw new AppError(
      statusCodes.BAD_REQUEST,
      'This account has no password yet. Use "forgot password" to set one',
    );
  }
  if (!(await bcrypt.compare(currentPassword, user.password))) {
    throw new AppError(statusCodes.BAD_REQUEST, 'Password is incorrect');
  }
  if (currentPassword === newPassword) {
    throw new AppError(
      statusCodes.BAD_REQUEST,
      'Please give different password from current password',
    );
  }

  user.password = newPassword;
  await user.save();
  await revokeEverywhere(auth.id, auth.sid);
};

const deleteAccount = async (auth: AuthUser) => {
  const user = await User.findById(auth.id);
  if (!user) throw new AppError(statusCodes.NOT_FOUND, 'No User found');

  // First, and fatal if it fails: never keep billing a deleted customer.
  await SubscriptionService.cancelForDeletedUser(user);
  await user.deleteOne();
  await revokeEverywhere(auth.id);
  await deleteFile(user.image);
};

const refresh = (refreshToken: string) =>
  rotateSession(refreshToken, async userId => {
    const user = await User.findById(userId);
    return user && !user.is_deleted ? user : null;
  });

/* ------------------------------ social login ------------------------------ */

const providerImage = async ({ provider, image }: ProviderProfile) => {
  if (!image) return '';
  if (provider === 'google_id') return image; // stable public URL
  try {
    return await saveImage(await downloadImage(image));
  } catch (err) {
    logger.warn({ err, provider }, 'Could not copy the profile picture');
    return '';
  }
};

const findOrCreateSocialUser = async (
  profile: ProviderProfile,
): Promise<UserDocument> => {
  const { provider, id, emailVerified, name } = profile;
  const email = profile.email?.toLowerCase();

  // The provider's user id is the identity. Emails can change hands.
  const known = await User.findOne({ [provider]: id });
  if (known) return known;

  if (!email) {
    throw new AppError(
      statusCodes.BAD_REQUEST,
      'The provider did not share an email address',
    );
  }

  const existing = await User.findOne({ email });
  if (!existing) {
    return User.create({
      email,
      name: name ?? '',
      image: await providerImage(profile),
      [provider]: id,
      role: USER_ROLES.USER,
      verified: emailVerified,
    });
  }

  if (!emailVerified) {
    throw new AppError(
      statusCodes.CONFLICT,
      'An account with this email already exists. Log in with your original method',
    );
  }

  if (!existing.verified) {
    unlinkProviders(existing);
    existing.password = undefined; // set by someone unproven, see above
    existing.verified = true;
    await revokeEverywhere(String(existing._id));
  }
  existing[provider] = id;
  existing.name ||= name ?? '';
  existing.image ||= await providerImage(profile);
  await existing.save();
  return existing;
};

const socialLogin = async (profile: ProviderProfile) => {
  const user = await findOrCreateSocialUser(profile);
  if (user.is_deleted) {
    throw new AppError(statusCodes.UNAUTHORIZED, 'This account was deleted');
  }
  if (!user.verified) {
    // The provider does not vouch for the email, so the user has to prove it.
    await sendOtp(user, 'verify');
    throw new AppError(
      statusCodes.FORBIDDEN,
      'Please verify your email. We sent a code to it',
    );
  }
  return openSession(user);
};

export const AuthService = {
  login,
  forgotPassword,
  resendVerification,
  verifyOtp,
  resetPassword,
  changePassword,
  deleteAccount,
  refresh,
  revokeEverywhere,
  socialLogin,
};
