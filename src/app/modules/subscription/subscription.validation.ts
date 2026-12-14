import { z } from 'zod';

const cancel = z.object({
  body: z.object({ immediately: z.boolean().default(false) }),
});

export const SubscriptionValidation = { cancel };
