import type { NextFunction, Request, Response } from 'express';

import { AppError, type ErrorCode } from '../shared/app-error.js';
import { mapDatabaseError } from '../shared/pg-errors.js';

interface BodyParserError extends Error {
    status: number;
    type: string;
}

const isBodyParserError = (error: unknown): error is BodyParserError =>
    error instanceof Error && 'status' in error && 'type' in error;

export const sendError = (
    res: Response,
    statusCode: number,
    code: ErrorCode,
    message: string,
    details?: unknown,
): void => {
    const error = details === undefined ? { code, message } : { code, message, details };

    res.status(statusCode).json({
        success: false,
        error: { ...error, requestId: res.locals.requestId },
    });
};

export const notFound = (req: Request, res: Response): void => {
    sendError(res, 404, 'NOT_FOUND', `Route ${req.method} ${req.path} not found`);
};

export const errorHandler = (
    error: unknown,
    _req: Request,
    res: Response,
    next: NextFunction,
): void => {
    if (res.headersSent) {
        next(error);
        return;
    }

    if (error instanceof AppError) {
        sendError(res, error.statusCode, error.code, error.message, error.details);
        return;
    }

    const databaseError = mapDatabaseError(error);

    if (databaseError) {
        // A ledger imbalance, audit mutation or database outage is logged with its original stack.
        if (databaseError.statusCode >= 500) {
            res.err = error instanceof Error ? error : new Error(String(error));
        }

        const { statusCode, code, message, details } = databaseError;
        sendError(res, statusCode, code, message, details);
        return;
    }

    if (isBodyParserError(error) && error.type === 'entity.too.large') {
        sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds the 100 kB limit');
        return;
    }

    if (isBodyParserError(error) && error.status < 500) {
        sendError(res, 400, 'VALIDATION_FAILED', 'Request body could not be parsed');
        return;
    }

    // pino-http reads res.err and logs the stack once on the completed request line.
    res.err = error instanceof Error ? error : new Error(String(error));
    sendError(res, 500, 'INTERNAL', 'Unexpected server error');
};
