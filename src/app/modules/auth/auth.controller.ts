import { Request, Response } from 'express';
import statusCodes from 'http-status-codes';
import config from '../../../config';
import { disconnectSession } from '../../../infra/socket';
import sendResponse from '../../../shared/sendResponse';
import AppError from '../../errors/AppError';
import { clientIp } from '../../middlewares/rateLimit';
import {
  ProviderProfile,
  verifyAppleToken,
  verifyFacebookToken,
  verifyGoogleToken,
} from './auth.lib';
import { AuthService } from './auth.service';
import { revokeSession } from './session.service';

// Express 5 forwards rejected promises to the error handler, so async
// controllers need no wrapper.

const REFRESH_COOKIE = 'refresh_token';

const cookieOptions = {
  httpOnly: true,
  // Browsers drop SameSite=None cookies that are not Secure.
  secure: config.is_production || config.cookie_same_site === 'none',
  sameSite: config.cookie_same_site,
  path: '/api/v1/auth',
};

const setRefreshCookie = (
  res: Response,
  token: string,
  ttlSeconds = config.jwt.refresh_ttl_seconds,
) =>
  res.cookie(REFRESH_COOKIE, token, {
    ...cookieOptions,
    maxAge: ttlSeconds * 1000,
  });

const ok = <T>(res: Response, message: string, data?: T) =>
  sendResponse(res, {
    success: true,
    status_code: statusCodes.OK,
    message,
    data,
  });

const verifyEmail = async (req: Request, res: Response) => {
  const { email, one_time_code } = req.body;
  const { message, data } = await AuthService.verifyOtp(
    email,
    one_time_code,
    clientIp(req),
  );
  if ('refresh_token' in data) setRefreshCookie(res, data.refresh_token);
  ok(res, message, data);
};

const loginUser = async (req: Request, res: Response) => {
  const result = await AuthService.login(req.body.email, req.body.password);
  setRefreshCookie(res, result.refresh_token);
  ok(res, 'User login successfully', result);
};

const forgetPassword = async (req: Request, res: Response) => {
  await AuthService.forgotPassword(req.body.email);
  ok(res, 'If an account exists for this email, we sent a code to it');
};

const resendVerificationEmail = async (req: Request, res: Response) => {
  await AuthService.resendVerification(req.body.email);
  ok(res, 'If this email is waiting for verification, we sent a code to it');
};

const resetPassword = async (req: Request, res: Response) => {
  const [scheme, token] = req.headers.authorization?.split(' ') ?? [];
  if (scheme !== 'Bearer' || !token) {
    throw new AppError(
      statusCodes.UNAUTHORIZED,
      'Authorization header is missing or invalid',
    );
  }
  await AuthService.resetPassword(token, req.body.newPassword);
  ok(res, 'Password reset successfully');
};

const changePassword = async (req: Request, res: Response) => {
  const { currentPassword, newPassword } = req.body;
  await AuthService.changePassword(req.user, currentPassword, newPassword);
  ok(res, 'Password changed successfully');
};

const deleteAccount = async (req: Request, res: Response) => {
  await AuthService.deleteAccount(req.user);
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  ok(res, 'Account Deleted successfully');
};

const refreshToken = async (req: Request, res: Response) => {
  const token = req.body.token ?? req.cookies[REFRESH_COOKIE];
  if (!token) {
    throw new AppError(statusCodes.BAD_REQUEST, 'Token is required!');
  }
  const { refresh_ttl_seconds, ...tokens } = await AuthService.refresh(token);
  setRefreshCookie(res, tokens.refresh_token, refresh_ttl_seconds);
  ok(res, 'Generate Access Token successfully', tokens);
};

const logout = async (req: Request, res: Response) => {
  await revokeSession(req.user.id, req.user.sid);
  disconnectSession(req.user.sid);
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  ok(res, 'Logged out successfully');
};

const logoutAll = async (req: Request, res: Response) => {
  await AuthService.revokeEverywhere(req.user.id);
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  ok(res, 'Logged out from all devices');
};

const finishSocialLogin = async (
  res: Response,
  profile: ProviderProfile,
  message: string,
) => {
  const result = await AuthService.socialLogin(profile);
  setRefreshCookie(res, result.refresh_token);
  ok(res, message, result);
};

const googleLogin = async (req: Request, res: Response) =>
  finishSocialLogin(
    res,
    await verifyGoogleToken(req.body.id_token),
    'User login successfully',
  );

const facebookLogin = async (req: Request, res: Response) =>
  finishSocialLogin(
    res,
    await verifyFacebookToken(req.body.access_token ?? req.body.token),
    'User login successfully',
  );

const appleLogin = async (req: Request, res: Response) => {
  const profile = await verifyAppleToken(req.body.id_token ?? req.body.token);
  return finishSocialLogin(
    res,
    { ...profile, name: req.body.name },
    'User login successfully via Apple',
  );
};

export const AuthController = {
  verifyEmail,
  loginUser,
  forgetPassword,
  resendVerificationEmail,
  resetPassword,
  changePassword,
  deleteAccount,
  refreshToken,
  logout,
  logoutAll,
  googleLogin,
  facebookLogin,
  appleLogin,
};
