import type { mongo } from 'mongoose';
import { TErrorSource, TGenericErrorResponse } from '../interface';

/** MongoDB E11000: a unique index rejected the write. */
const handleDuplicateError = (
  err: mongo.MongoServerError,
): TGenericErrorResponse => {
  const fields = Object.keys(err.keyPattern ?? {});
  const errorSources: TErrorSource = (fields.length ? fields : ['']).map(
    path => ({ path, message: `${path || 'Value'} already exists` }),
  );

  return { status_code: 409, message: errorSources[0].message, errorSources };
};

export default handleDuplicateError;
