import { ErrorRequestHandler } from 'express';
import { JsonWebTokenError } from 'jsonwebtoken';
import { mongo, Error as MongooseError } from 'mongoose';
import { MulterError } from 'multer';
import { ZodError } from 'zod';
import config from '../../config';
import AppError from '../errors/AppError';
import handleCastError from '../errors/handleCastError';
import handleDuplicateError from '../errors/handleDuplicateError';
import handleValidationError from '../errors/handleValidationError';
import handleZodError from '../errors/handleZodError';
import { TGenericErrorResponse } from '../interface';

const simple = (
  status_code: number,
  message: string,
): TGenericErrorResponse => ({
  status_code,
  message,
  errorSources: [{ path: '', message }],
});

const toResponse = (err: unknown): TGenericErrorResponse => {
  if (err instanceof ZodError) return handleZodError(err);
  if (err instanceof MongooseError.ValidationError) {
    return handleValidationError(err);
  }
  if (err instanceof MongooseError.CastError) return handleCastError(err);
  if (err instanceof mongo.MongoServerError && err.code === 11000) {
    return handleDuplicateError(err);
  }
  if (err instanceof AppError) return simple(err.status_code, err.message);
  if (err instanceof JsonWebTokenError) {
    return simple(401, 'Invalid or expired token');
  }
  if (err instanceof MulterError) {
    return simple(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, err.message);
  }
  // Errors raised by Express itself, e.g. malformed JSON or a body over limit.
  const { status, expose, message } = err as {
    status?: number;
    expose?: boolean;
    message?: string;
  };
  if (expose && status && status < 500) {
    return simple(status, message ?? 'Bad request');
  }
  // Anything else is a bug or an outage. Never leak its details to clients.
  return simple(500, 'Something went wrong');
};

const globalErrorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  const { status_code, message, errorSources } = toResponse(err);
  if (status_code >= 500) req.log.error({ err }, 'Request failed');
  else req.log.debug({ err }, 'Request rejected');

  res.status(status_code).json({
    success: false,
    message,
    errorSources,
    request_id: req.id,
    ...(config.node_env === 'development' && { stack: err?.stack }),
  });
};

export default globalErrorHandler;
