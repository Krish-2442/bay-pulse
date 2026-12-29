import { Router } from 'express';

import { validate } from '../../http/validate.js';
import { rateLimitByIp, rateLimitSessionByIp } from '../../infra/redis/rate-limit.middleware.js';
import { rateLimitCaller } from '../billing/entitlements.middleware.js';
import * as authController from './auth.controller.js';
import { requireAuth } from './auth.middleware.js';
import {
    loginBodySchema,
    oauthCallbackQuerySchema,
    oauthProviderParamsSchema,
    registerBodySchema,
    verifyEmailBodySchema,
} from './identity.validation.js';

/**
 * Mounted under /api/v1. Refresh and logout read only the `rt` cookie, so they take no body.
 * Every route a caller reaches before signing in is limited per client IP: 20 a
 * minute, and a separate 120 a minute for refresh and logout.
 */
export const createAuthRouter = (): Router => {
    const router = Router();

    router.post(
        '/auth/register',
        rateLimitByIp,
        validate({ body: registerBodySchema }),
        authController.register,
    );
    router.post(
        '/auth/verify-email',
        rateLimitByIp,
        validate({ body: verifyEmailBodySchema }),
        authController.verifyEmail,
    );
    router.post(
        '/auth/login',
        rateLimitByIp,
        validate({ body: loginBodySchema }),
        authController.login,
    );
    router.post('/auth/refresh', rateLimitSessionByIp, authController.refresh);
    router.post('/auth/logout', rateLimitSessionByIp, authController.logout);

    router.get(
        '/auth/oauth/:provider/start',
        rateLimitByIp,
        validate({ params: oauthProviderParamsSchema }),
        authController.startOAuth,
    );
    router.get(
        '/auth/oauth/:provider/callback',
        rateLimitByIp,
        validate({ params: oauthProviderParamsSchema, query: oauthCallbackQuerySchema }),
        authController.completeOAuth,
    );

    router.get('/me', requireAuth, rateLimitCaller, authController.getMe);

    return router;
};
