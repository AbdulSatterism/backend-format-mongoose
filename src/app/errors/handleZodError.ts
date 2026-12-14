import { ZodError } from 'zod';
import { TErrorSource, TGenericErrorResponse } from '../interface';

const handleZodError = (err: ZodError): TGenericErrorResponse => {
  const errorSources: TErrorSource = err.issues.map(issue => {
    return {
      path: String(issue.path.at(-1) ?? ''),
      message: issue.message,
    };
  });

  const status_code = 400;

  return {
    status_code,
    message: 'validation error',
    errorSources,
  };
};

export default handleZodError;
