import type { NextFunction, Request, Response } from 'express';

import { newId } from '../shared/ids.js';

// Client-supplied IDs are copied into logs and job data, so only a strict charset is trusted.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export const resolveRequestId = (incoming: string | string[] | undefined): string =>
    typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming) ? incoming : newId();

export const requestId = (req: Request, res: Response, next: NextFunction): void => {
    const id = resolveRequestId(req.headers['x-request-id']);

    res.locals.requestId = id;
    res.setHeader('X-Request-ID', id);
    next();
};
