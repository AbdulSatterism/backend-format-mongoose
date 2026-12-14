import Stripe from 'stripe';
import config from '../../../config';

export const stripe = new Stripe(config.stripe.secret_key, {
  typescript: true,
  maxNetworkRetries: 2,
  timeout: 20_000,
  appInfo: { name: 'subscription-service', version: '1.0.0' },
});
