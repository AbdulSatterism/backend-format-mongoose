import { RequestHandler } from 'express';
import statusCodes from 'http-status-codes';
import AppError from '../errors/AppError';

const notFoundRoute: RequestHandler = () => {
  throw new AppError(statusCodes.NOT_FOUND, 'API not found');
};

export default notFoundRoute;
