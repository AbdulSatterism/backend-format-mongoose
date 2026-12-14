import { createHmac } from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import statusCodes from 'http-status-codes';
import jwt from 'jsonwebtoken';
import { JwksClient } from 'jwks-rsa';
import { z } from 'zod';
import config from '../../../config';
import AppError from '../../errors/AppError';

/** Identity proven by a provider. Never build one from client input. */
export interface ProviderProfile {
  provider: 'google_id' | 'facebook_id' | 'apple_id';
  id: string;
  email?: string;
  /** True only if the provider vouches that the user owns the address. */
  emailVerified: boolean;
  name?: string;
  image?: string;
}

const TIMEOUT_MS = 5_000;

const invalidToken = (provider: string) =>
  new AppError(
    statusCodes.UNAUTHORIZED,
    `Invalid or expired ${provider} token`,
  );

const notConfigured = (provider: string) =>
  new AppError(
    statusCodes.NOT_IMPLEMENTED,
    `${provider} login is not configured`,
  );

/* --------------------------------- Google --------------------------------- */

const googleClient = new OAuth2Client();

export const verifyGoogleToken = async (
  idToken: string,
): Promise<ProviderProfile> => {
  const audience = config.social.google_client_ids;
  // Without an audience the library would accept tokens issued to ANY app.
  if (!audience.length) throw notConfigured('Google');

  const ticket = await googleClient
    .verifyIdToken({ idToken, audience })
    .catch(() => {
      throw invalidToken('Google');
    });
  const payload = ticket.getPayload();
  if (!payload) throw invalidToken('Google');

  return {
    provider: 'google_id',
    id: payload.sub,
    email: payload.email,
    emailVerified: payload.email_verified === true,
    name: payload.name,
    image: payload.picture,
  };
};

/* ---------------------------------- Apple --------------------------------- */

const APPLE_ISSUER = 'https://appleid.apple.com';

const appleKeys = new JwksClient({
  jwksUri: `${APPLE_ISSUER}/auth/keys`,
  cache: true,
  rateLimit: true,
  timeout: TIMEOUT_MS,
});

export const verifyAppleToken = async (
  idToken: string,
): Promise<ProviderProfile> => {
  const [first, ...rest] = config.social.apple_client_ids;
  if (!first) throw notConfigured('Apple');

  try {
    const header = jwt.decode(idToken, { complete: true })?.header;
    const key = await appleKeys.getSigningKey(header?.kid);
    const payload = jwt.verify(idToken, key.getPublicKey(), {
      algorithms: ['RS256'],
      issuer: APPLE_ISSUER,
      audience: [first, ...rest],
    });
    if (typeof payload === 'string' || !payload.sub) throw new Error('No sub');

    return {
      provider: 'apple_id',
      id: payload.sub,
      email: payload.email,
      // Apple sends this claim as a boolean or as a string.
      emailVerified: String(payload.email_verified) === 'true',
    };
  } catch {
    throw invalidToken('Apple');
  }
};

/* -------------------------------- Facebook -------------------------------- */

const debugTokenSchema = z.object({
  data: z.object({
    is_valid: z.literal(true),
    app_id: z.string(),
    user_id: z.string(),
  }),
});

const meSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  email: z.string().optional(),
  picture: z.object({ data: z.object({ url: z.url() }) }).optional(),
});

const graph = async (path: string, params: Record<string, string>) => {
  const url = new URL(path, 'https://graph.facebook.com');
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return response.json() as Promise<unknown>;
};

export const verifyFacebookToken = async (
  accessToken: string,
): Promise<ProviderProfile> => {
  const { facebook_app_id: appId, facebook_app_secret: secret } = config.social;
  if (!appId || !secret) throw notConfigured('Facebook');

  try {
    // `/me` alone would accept a token that the user gave to a different app.
    const { data } = debugTokenSchema.parse(
      await graph('/debug_token', {
        input_token: accessToken,
        access_token: `${appId}|${secret}`,
      }),
    );
    if (data.app_id !== appId) throw new Error('Token is for another app');

    const me = meSchema.parse(
      await graph('/me', {
        access_token: accessToken,
        appsecret_proof: createHmac('sha256', secret)
          .update(accessToken)
          .digest('hex'),
        fields: 'id,name,email,picture.width(300).height(300)',
      }),
    );
    if (me.id !== data.user_id) throw new Error('User mismatch');

    return {
      provider: 'facebook_id',
      id: me.id,
      email: me.email,
      emailVerified: false, // Facebook gives no such guarantee
      name: me.name,
      image: me.picture?.data.url,
    };
  } catch {
    throw invalidToken('Facebook');
  }
};

/** Copies a provider's picture, because those URLs expire. */
export const downloadImage = async (url: string): Promise<Buffer> => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Image download: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};
