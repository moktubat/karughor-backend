import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';
import multer from 'multer';
import { ApiError } from '../utils/ApiError.js';

// Response shape is stable for every error (MED-06; the frontend relies on it):
//   { success: false, error: { message, statusCode, details?, requestId? } }
// Only messages we wrote ourselves reach the client. Anything unexpected is
// logged on the server with a request id and returned as a generic 500.

const send = (res: Response, statusCode: number, message: string, extra: Record<string, unknown> = {}) =>
    res.status(statusCode).json({ success: false, error: { message, statusCode, ...extra } });

export const errorHandler = (err: any, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ApiError) {
        if (err.statusCode >= 500) console.error(`[error] ${req.method} ${req.originalUrl}:`, err);
        return send(res, err.statusCode, err.message);
    }

    // Malformed ObjectId (or other cast failure) in a param, query or body.
    if (err?.name === 'CastError') {
        return send(res, 400, err.kind === 'ObjectId' ? 'Invalid ID' : 'Invalid value');
    }

    if (err?.name === 'ValidationError' && err.errors) {
        const messages = Object.values(err.errors).map((e: any) => e.message);
        return send(res, 400, messages.join(', '));
    }

    if (err?.code === 11000) {
        const field = Object.keys(err.keyPattern || {})[0] || 'Value';
        return send(res, 400, `${field} already exists`);
    }

    if (err?.name === 'JsonWebTokenError' || err?.name === 'TokenExpiredError') {
        return send(res, 401, err.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token');
    }

    // Upload errors (file too large, too many files, unexpected field).
    if (err instanceof multer.MulterError) {
        return send(res, err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, err.code === 'LIMIT_FILE_SIZE' ? 'File is too large' : 'Invalid file upload');
    }

    // body-parser errors (malformed JSON, payload too large) carry a 4xx status.
    if (err?.type && typeof err.status === 'number' && err.status >= 400 && err.status < 500) {
        return send(res, err.status, err.type === 'entity.parse.failed' ? 'Malformed request body' : 'Invalid request');
    }

    const requestId = randomUUID();
    console.error(`[error] ${requestId} ${req.method} ${req.originalUrl}:`, err);
    return send(res, 500, 'Something went wrong. Please try again.', { requestId });
};
