import { z } from 'zod';
import { consume, publish, QUEUES } from '../infra/rabbitmq';
import { EmailMessage, sendEmail } from '../shared/email';

const emailSchema = z.object({
  to: z.email(),
  subject: z.string().min(1),
  html: z.string().min(1),
});

export const enqueueEmail = (message: EmailMessage) =>
  publish(QUEUES.email, message);

export const startEmailWorker = () =>
  consume(QUEUES.email, 5, async body => {
    await sendEmail(emailSchema.parse(body));
  });
