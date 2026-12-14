import { RequestHandler } from 'express';
import { StatusCodes } from 'http-status-codes';
import AppError from '../../errors/AppError';
import { User } from '../user/user.model';

/** Use after auth() on routes that only paying users may call. */
export const requireActiveSubscription: RequestHandler = async (
  req,
  _res,
  next,
) => {
  const user = await User.findById(req.user.id).select('subscription').lean();
  if (!user?.subscription?.isActive) {
    throw new AppError(
      StatusCodes.FORBIDDEN,
      'Active subscription required to access this resource',
    );
  }
  next();
};
