import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { listQuerySchema } from '../../builder/paginate';
import { emailField, newPasswordField } from '../auth/auth.validation';

const phone = z
  .string()
  .trim()
  .regex(/^\+?\d{6,15}$/, 'Invalid phone number');

const createUser = z.object({
  body: z.object({
    email: emailField,
    password: newPasswordField,
    name: z.string().trim().max(100).optional(),
  }),
});

/** Lists every field a user may change. Anything else is stripped. */
const updateProfile = z.object({
  body: z.object({
    name: z.string().trim().min(1).max(100).optional(),
    phone: phone.optional(),
    gender: z.enum(['MALE', 'FEMALE', 'OTHERS']).optional(),
  }),
});

const listUsers = z.object({
  query: listQuerySchema(['created_at', 'name', 'email']),
});

const userId = z.object({
  params: z.object({ id: z.string().refine(isValidObjectId, 'Invalid id') }),
});

const searchByPhone = z.object({ query: z.object({ searchTerm: phone }) });

export const UserValidation = {
  createUser,
  updateProfile,
  listUsers,
  userId,
  searchByPhone,
};
