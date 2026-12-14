import type { USER_ROLES } from '../../../enums/user';
import type { ISubscription } from '../subscription/subscription.interface';

export interface IUser {
  name?: string;
  email: string;
  /** Absent for accounts that only use social login. Not selected by default. */
  password?: string;
  phone?: string;
  google_id?: string;
  facebook_id?: string;
  apple_id?: string;
  role: USER_ROLES;
  gender?: 'MALE' | 'FEMALE' | 'OTHERS';
  image?: string;
  is_deleted: boolean;
  verified: boolean;

  stripe_customer_id?: string;
  subscription?: ISubscription | null;
}
