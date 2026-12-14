import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { SubscriptionService } from './subscription.services';
import sendResponse from '../../../shared/sendResponse';
import AppError from '../../errors/AppError';
import { runReconciliation } from './subscription.monitor';

const createCheckoutSession = async (req: Request, res: Response) => {
  const userId = req.user.id;
  const result = await SubscriptionService.createCheckoutSession(userId);

  sendResponse(res, {
    success: true,
    status_code: StatusCodes.CREATED,
    message: 'Checkout session created successfully',
    data: result,
  });
};

const getStatus = async (req: Request, res: Response) => {
  const userId = req.user.id;
  const result = await SubscriptionService.getStatus(userId);

  sendResponse(res, {
    success: true,
    status_code: StatusCodes.OK,
    message: 'Subscription status retrieved successfully',
    data: result,
  });
};

const cancelSubscription = async (req: Request, res: Response) => {
  const userId = req.user.id;
  const immediately: boolean = req.body.immediately;
  const result = await SubscriptionService.cancel(userId, immediately);

  sendResponse(res, {
    success: true,
    status_code: StatusCodes.OK,
    message: immediately
      ? 'Subscription canceled immediately'
      : 'Subscription will cancel at the end of the current period',
    data: result,
  });
};

const sync = async (_req: Request, res: Response) => {
  if (!(await runReconciliation())) {
    throw new AppError(StatusCodes.CONFLICT, 'A sync is already running');
  }
  sendResponse(res, {
    success: true,
    status_code: StatusCodes.OK,
    message: 'Subscription sync completed',
  });
};

export const SubscriptionController = {
  sync,
  createCheckoutSession,
  getStatus,
  cancelSubscription,
};
