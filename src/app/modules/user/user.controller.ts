import { Request, Response } from 'express';
import statusCodes from 'http-status-codes';
import sendResponse from '../../../shared/sendResponse';
import type { ListQuery } from '../../builder/paginate';
import { UserService } from './user.service';

const createUser = async (req: Request, res: Response) => {
  await UserService.createUser(req.body);

  sendResponse(res, {
    success: true,
    status_code: statusCodes.OK,
    message: 'Please check your email to verify your account.',
  });
};

const getAllUser = async (req: Request, res: Response) => {
  const { data, meta } = await UserService.getAllUsers(
    req.query as unknown as ListQuery, // parsed by validateRequest
  );

  sendResponse(res, {
    success: true,
    status_code: statusCodes.OK,
    message: 'all user retrieved successfully',
    meta,
    data,
  });
};

const getUserProfile = async (req: Request, res: Response) => {
  sendResponse(res, {
    success: true,
    status_code: statusCodes.OK,
    message: 'Profile data retrieved successfully',
    data: await UserService.getUserById(req.user.id),
  });
};

const updateProfile = async (req: Request, res: Response) => {
  const image: string | undefined = res.locals.files.image;
  const result = await UserService.updateProfile(req.user.id, {
    ...req.body,
    ...(image && { image }),
  });

  sendResponse(res, {
    success: true,
    status_code: statusCodes.OK,
    message: 'Profile updated successfully',
    data: result,
  });
};

const getSingleUser = async (req: Request, res: Response) => {
  sendResponse(res, {
    success: true,
    status_code: statusCodes.OK,
    message: 'User retrieved successfully',
    data: await UserService.getUserById(String(req.params.id)),
  });
};

const searchByPhone = async (req: Request, res: Response) => {
  sendResponse(res, {
    success: true,
    status_code: statusCodes.OK,
    message: 'get user by searching phone number',
    data: await UserService.searchByPhone(
      req.query.searchTerm as string,
      req.user.id,
    ),
  });
};

export const UserController = {
  createUser,
  getUserProfile,
  updateProfile,
  searchByPhone,
  getSingleUser,
  getAllUser,
};
