import { z } from 'zod';

export const emailField = z.string().trim().toLowerCase().pipe(z.email());

/** bcrypt reads only the first 72 bytes, so longer input must be rejected. */
export const newPasswordField = z
  .string()
  .min(8, 'Password must have at least 8 characters')
  .refine(
    value => Buffer.byteLength(value) <= 72,
    'Password must have at most 72 bytes',
  );

const token = z.string().min(1).max(8192);

const login = z.object({
  body: z.object({ email: emailField, password: z.string().min(1).max(200) }),
});

const emailOnly = z.object({ body: z.object({ email: emailField }) });

const verifyEmail = z.object({
  body: z.object({
    email: emailField,
    // Sent as a number or a string, depending on the client.
    one_time_code: z
      .union([z.string(), z.number()])
      .transform(String)
      .pipe(z.string().regex(/^\d{6}$/, 'One time code must have 6 digits')),
  }),
});

const resetPassword = z.object({
  body: z.object({ newPassword: newPasswordField }),
});

const changePassword = z.object({
  body: z.object({
    currentPassword: z.string().min(1).max(200),
    newPassword: newPasswordField,
  }),
});

/** The controller falls back to the cookie when the body has no token. */
const refreshToken = z.object({
  body: z.object({ token: token.optional() }),
});

const googleLogin = z.object({ body: z.object({ id_token: token }) });

/** `token` is accepted as an alias because older clients send it. */
const appleLogin = z.object({
  body: z
    .object({
      id_token: token.optional(),
      token: token.optional(),
      // Apple gives the name only to the client, and only on first login.
      name: z.string().trim().max(100).optional(),
    })
    .refine(body => body.id_token ?? body.token, 'id_token is required'),
});

const facebookLogin = z.object({
  body: z
    .object({ access_token: token.optional(), token: token.optional() })
    .refine(
      body => body.access_token ?? body.token,
      'access_token is required',
    ),
});

export const AuthValidation = {
  login,
  emailOnly,
  verifyEmail,
  resetPassword,
  changePassword,
  refreshToken,
  googleLogin,
  appleLogin,
  facebookLogin,
};
