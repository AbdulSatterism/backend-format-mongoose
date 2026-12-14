import express from 'express';
import { USER_ROLES } from '../../../enums/user';
import auth from '../../middlewares/auth';
import { authLimiter, loginLimiter } from '../../middlewares/rateLimit';
import validateRequest from '../../middlewares/validateRequest';
import { AuthController } from './auth.controller';
import { AuthValidation } from './auth.validation';

const router = express.Router();

router.post(
  '/login',
  authLimiter,
  loginLimiter,
  validateRequest(AuthValidation.login),
  AuthController.loginUser,
);

router.post(
  '/google-login',
  authLimiter,
  validateRequest(AuthValidation.googleLogin),
  AuthController.googleLogin,
);
router.post(
  '/facebook-login',
  authLimiter,
  validateRequest(AuthValidation.facebookLogin),
  AuthController.facebookLogin,
);
router.post(
  '/apple-login',
  authLimiter,
  validateRequest(AuthValidation.appleLogin),
  AuthController.appleLogin,
);

router.post(
  '/verify-email',
  authLimiter,
  validateRequest(AuthValidation.verifyEmail),
  AuthController.verifyEmail,
);
router.post(
  '/resend-otp',
  authLimiter,
  validateRequest(AuthValidation.emailOnly),
  AuthController.resendVerificationEmail,
);
router.post(
  '/forgot-password',
  authLimiter,
  validateRequest(AuthValidation.emailOnly),
  AuthController.forgetPassword,
);
router.post(
  '/reset-password',
  authLimiter,
  validateRequest(AuthValidation.resetPassword),
  AuthController.resetPassword,
);

// Same handler: the token may come from the body or from the cookie. No access
// token is required, because an expired one is the reason to call this.
router.post(
  ['/refresh-token', '/access-token'],
  validateRequest(AuthValidation.refreshToken),
  AuthController.refreshToken,
);

router.post('/logout', auth(), AuthController.logout);
router.post('/logout-all', auth(), AuthController.logoutAll);

router.post(
  '/change-password',
  authLimiter,
  auth(),
  validateRequest(AuthValidation.changePassword),
  AuthController.changePassword,
);
router.delete(
  '/delete-account',
  auth(USER_ROLES.USER),
  AuthController.deleteAccount,
);

export const AuthRoutes = router;
