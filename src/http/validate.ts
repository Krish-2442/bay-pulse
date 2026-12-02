import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';

import { AppError } from '../shared/app-error.js';

export type RequestPart = 'params' | 'query' | 'body';

export interface RequestSchemas {
    params?: z.ZodType;
    query?: z.ZodType;
    body?: z.ZodType;
}

export interface ValidatedInput<TBody = unknown, TQuery = unknown, TParams = unknown> {
    body: TBody;
    query: TQuery;
    params: TParams;
}

export interface ValidationIssue {
    location: RequestPart;
    path: string;
    code: string;
    message: string;
}

const REQUEST_PARTS: RequestPart[] = ['params', 'query', 'body'];

const toValidationIssues = (location: RequestPart, error: z.ZodError): ValidationIssue[] => {
    return error.issues.map((issue) => ({
        location,
        path: issue.path.map(String).join('.'),
        code: issue.code,
        message: issue.message,
    }));
};

/**
 * Parses params, query and body against their schemas and stores the parsed values on
 * `res.locals.input`. A part without a schema stays `undefined`, so a controller can only read
 * input that a schema has accepted.
 */
export const validate = (schemas: RequestSchemas) => {
    return (req: Request, res: Response, next: NextFunction): void => {
        const input: ValidatedInput = { body: undefined, query: undefined, params: undefined };
        const issues: ValidationIssue[] = [];

        for (const part of REQUEST_PARTS) {
            const schema = schemas[part];

            if (!schema) {
                continue;
            }

            const result = schema.safeParse(req[part]);

            if (result.success) {
                input[part] = result.data;
            } else {
                issues.push(...toValidationIssues(part, result.error));
            }
        }

        if (issues.length > 0) {
            next(new AppError('VALIDATION_FAILED', 'Invalid request input', 400, { issues }));
            return;
        }

        // Express 5 makes req.query a read-only getter, so parsed values are stored on res.locals.
        res.locals.input = input;
        next();
    };
};
