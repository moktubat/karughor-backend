import { Request, Response, NextFunction } from 'express';
import { ApiError } from '../utils/ApiError.js';

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/**
 * Rejects a malformed ObjectId route parameter with 400 "Invalid ID" before any
 * database call (HIGH-08). Same message as the CastError mapping in
 * error.middleware.ts, so clients see no difference.
 */
export const validateObjectIdParam = (name = 'id') =>
    (req: Request, _res: Response, next: NextFunction) => {
        const value = req.params[name];
        if (typeof value !== 'string' || !OBJECT_ID.test(value)) {
            return next(new ApiError(400, 'Invalid ID'));
        }
        next();
    };
