import { RequestHandler } from 'express';
import statusCodes from 'http-status-codes';
import type { USER_ROLES } from '../../enums/user';
import AppError from '../errors/AppError';
import { authenticateToken } from '../modules/auth/session.service';

/** Requires a valid access token whose session has not been revoked. */
const auth =
  (...roles: USER_ROLES[]): RequestHandler =>
  async (req, _res, next) => {
    const [scheme, token] = req.headers.authorization?.split(' ') ?? [];
    if (scheme !== 'Bearer' || !token) {
      throw new AppError(statusCodes.UNAUTHORIZED, 'You are not authorized');
    }

    req.user = await authenticateToken(token);

    if (roles.length && !roles.includes(req.user.role)) {
      throw new AppError(
        statusCodes.FORBIDDEN,
        "You don't have permission to access this API",
      );
    }
    next();
  };

export default auth;
