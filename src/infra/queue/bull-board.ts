import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import helmet from 'helmet';

import { env } from '../../config/env.js';
import { AppError } from '../../shared/app-error.js';
import { getQueue, QUEUE_NAMES } from './queues.js';

export const BULL_BOARD_PATH = '/admin/queues';

// The bundled UI loads its scripts from its own /static path and only Google Fonts from outside,
// which helmet's defaults already allow; on http://localhost Safari would upgrade those to https.
export const bullBoardContentSecurityPolicy = helmet.contentSecurityPolicy({
    directives: { upgradeInsecureRequests: null },
});

let dashboard: RequestHandler | null = null;

const buildDashboard = (): RequestHandler => {
    const serverAdapter = new ExpressAdapter();

    // Must equal the mount path in app.ts, or the UI's asset and API URLs 404.
    serverAdapter.setBasePath(BULL_BOARD_PATH);
    createBullBoard({
        queues: QUEUE_NAMES.map((name) => {
            // Hides the retry, clean and remove buttons, and refuses those API calls with 405.
            return new BullMQAdapter(getQueue(name), { readOnlyMode: env.DEMO_MODE });
        }),
        serverAdapter,
    });

    const router: RequestHandler = serverAdapter.getRouter();
    return router;
};

/** Refuses every write before it reaches the dashboard, whatever its own routes check. */
export const createBoardWriteGuard = (readOnly: boolean): RequestHandler => {
    return (req: Request, _res: Response, next: NextFunction): void => {
        if (readOnly && req.method !== 'GET' && req.method !== 'HEAD') {
            throw new AppError('FORBIDDEN', 'The queue dashboard is read-only here', 403);
        }

        next();
    };
};

export const boardWriteGuard: RequestHandler = createBoardWriteGuard(env.DEMO_MODE);

/**
 * Built on the first authorised request: building it opens the queues' Redis connection, which
 * an API process that nobody opens the dashboard on never needs to pay for.
 */
export const queueDashboard = (req: Request, res: Response, next: NextFunction): void => {
    if (dashboard === null) {
        dashboard = buildDashboard();
    }

    dashboard(req, res, next);
};
