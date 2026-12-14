import { RequestHandler } from 'express';
import { ZodObject } from 'zod';

/**
 * Validates the request and REPLACES body/params/query with the parsed result.
 * Unknown keys are stripped, so a client cannot smuggle in fields (such as
 * `role`) that the schema does not list.
 */
const validateRequest =
  (schema: ZodObject): RequestHandler =>
  async (req, _res, next) => {
    const parsed = await schema.parseAsync({
      body: req.body ?? {},
      params: req.params,
      query: req.query,
      cookies: req.cookies,
    });

    if ('body' in parsed) req.body = parsed.body;
    if ('params' in parsed) req.params = parsed.params as typeof req.params;
    if ('query' in parsed) {
      // Express 5 exposes req.query through a getter, so plain assignment fails.
      Object.defineProperty(req, 'query', {
        value: parsed.query,
        configurable: true,
        enumerable: true,
        writable: true,
      });
    }
    next();
  };

export default validateRequest;
