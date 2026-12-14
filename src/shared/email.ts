import nodemailer from 'nodemailer';
import config from '../config';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
}

const transporter = nodemailer.createTransport({
  host: config.email.host,
  port: config.email.port,
  // 465 is implicit TLS. Other ports start in plain text and must upgrade.
  secure: config.email.port === 465,
  requireTLS: config.is_production && config.email.port !== 465,
  auth: config.email.user
    ? { user: config.email.user, pass: config.email.pass }
    : undefined,
  pool: true,
});

/** Throws on failure so that the queue can retry. Called only by the worker. */
export const sendEmail = (message: EmailMessage) =>
  transporter.sendMail({
    from: { name: config.app_name, address: config.email.from },
    ...message,
  });
