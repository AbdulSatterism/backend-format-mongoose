import type { AuthUser } from '../app/modules/auth/session.service';

declare global {
  namespace Express {
    interface Request {
      /** Set by the `auth()` middleware; only read it behind that middleware. */
      user: AuthUser;
    }
  }
}
