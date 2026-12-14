import express from 'express';
import { USER_ROLES } from '../../../enums/user';
import auth from '../../middlewares/auth';
import fileUploadHandler from '../../middlewares/fileUploadHandler';
import { authLimiter } from '../../middlewares/rateLimit';
import validateRequest from '../../middlewares/validateRequest';
import { UserController } from './user.controller';
import { UserValidation } from './user.validation';

const router = express.Router();

router.post(
  '/create-user',
  authLimiter,
  validateRequest(UserValidation.createUser),
  UserController.createUser,
);

router.get(['/profile', '/user'], auth(), UserController.getUserProfile);

// Order matters: authenticate before accepting an upload, and validate after
// the multipart body has been parsed.
router.patch(
  '/update-profile',
  auth(),
  fileUploadHandler({ image: { fileType: 'images', size: 10 * 1024 * 1024 } }),
  validateRequest(UserValidation.updateProfile),
  UserController.updateProfile,
);

router.get(
  '/user-search',
  auth(),
  validateRequest(UserValidation.searchByPhone),
  UserController.searchByPhone,
);

router.get(
  '/all-user',
  auth(USER_ROLES.ADMIN),
  validateRequest(UserValidation.listUsers),
  UserController.getAllUser,
);

router.get(
  '/get-single-user/:id',
  auth(USER_ROLES.ADMIN),
  validateRequest(UserValidation.userId),
  UserController.getSingleUser,
);

export const UserRoutes = router;
