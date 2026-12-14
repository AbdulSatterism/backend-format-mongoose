import { Router } from 'express';
import { USER_ROLES } from '../../../enums/user';
import auth from '../../middlewares/auth';
import validateRequest from '../../middlewares/validateRequest';
import { SubscriptionController } from './subscription.controller';
import { SubscriptionValidation } from './subscription.validation';

const router = Router();

router.post(
  '/create-intent',
  auth(),
  SubscriptionController.createCheckoutSession,
);

router.get('/status', auth(), SubscriptionController.getStatus);

// Not behind requireActiveSubscription: a past_due user must be able to cancel.
router.post(
  '/cancel',
  auth(),
  validateRequest(SubscriptionValidation.cancel),
  SubscriptionController.cancelSubscription,
);

// Admin-only manual reconciliation.
router.post('/sync', auth(USER_ROLES.ADMIN), SubscriptionController.sync);

export const subscriptionRoute = router;
