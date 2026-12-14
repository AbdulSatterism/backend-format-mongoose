import bcrypt from 'bcrypt';
import { model, Schema } from 'mongoose';
import config from '../../../config';
import { USER_ROLES } from '../../../enums/user';
import { subscriptionSchema } from '../subscription/subscription.interface';
import type { IUser } from './user.interface';

const userSchema = new Schema<IUser>(
  {
    name: { type: String, default: '', trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    password: { type: String, select: false },
    phone: { type: String, trim: true },
    google_id: { type: String },
    facebook_id: { type: String },
    apple_id: { type: String },
    role: {
      type: String,
      enum: Object.values(USER_ROLES),
      default: USER_ROLES.USER,
    },
    image: { type: String, default: '' },
    gender: { type: String, enum: ['MALE', 'FEMALE', 'OTHERS'] },
    is_deleted: { type: Boolean, default: false },
    verified: { type: Boolean, default: false },

    // Saved as soon as we create a Stripe customer, before any subscription.
    stripe_customer_id: { type: String },
    subscription: { type: subscriptionSchema, default: null },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    toJSON: {
      // `select: false` does not apply to documents that loaded or set it.
      transform: (_doc, ret) => {
        delete ret.password;
        return ret;
      },
    },
  },
);

/* --------------------------------- indexes -------------------------------- */

userSchema.index({ email: 1 }, { unique: true });
// Unique among the users that have the field; the others are not indexed.
for (const field of ['google_id', 'facebook_id', 'apple_id']) {
  userSchema.index(
    { [field]: 1 },
    { unique: true, partialFilterExpression: { [field]: { $type: 'string' } } },
  );
}
userSchema.index({ phone: 1 }, { sparse: true });
userSchema.index({ created_at: -1, _id: -1 }); // admin list
userSchema.index({ stripe_customer_id: 1 }, { sparse: true });
userSchema.index({ 'subscription.status': 1 }); // reconciliation job

/* ---------------------------------- hooks --------------------------------- */

// Only runs on save()/create(). Never set a password through an update query.
userSchema.pre('save', async function () {
  if (this.password && this.isModified('password')) {
    this.password = await bcrypt.hash(this.password, config.bcrypt_salt_rounds);
  }
});

export const User = model<IUser>('User', userSchema);
