import { Router } from 'express';

import { validate } from '../../http/validate.js';
import { rateLimitCaller } from '../billing/entitlements.middleware.js';
import { facilityParamsSchema } from '../facilities/facilities.validation.js';
import { requireAuth } from '../identity/auth.middleware.js';
import * as streamController from './stream.controller.js';
import { streamQuerySchema, streamTicketBodySchema } from './stream.validation.js';

/**
 * Mounted under /api/v1. The ticket route is the only place a Bearer token is checked; the
 * stream routes take the single-use ticket instead, because EventSource cannot send headers.
 * Roles are checked per channel when the ticket is issued.
 */
export const createStreamRouter = (): Router => {
    const router = Router();

    router.post(
        '/stream/ticket',
        requireAuth,
        rateLimitCaller,
        validate({ body: streamTicketBodySchema }),
        streamController.issueTicket,
    );

    router.get(
        '/stream/facilities/:fid',
        validate({ params: facilityParamsSchema, query: streamQuerySchema }),
        streamController.streamYard,
    );
    router.get(
        '/stream/availability/:fid',
        validate({ params: facilityParamsSchema, query: streamQuerySchema }),
        streamController.streamAvailability,
    );
    router.get('/stream/org', validate({ query: streamQuerySchema }), streamController.streamOrg);

    return router;
};
