import { Router } from 'express';

import { validate } from '../../http/validate.js';
import * as authController from './auth.controller.js';
import { requireAuth } from './auth.middleware.js';
import {
    loginBodySchema,
    oauthCallbackQuerySchema,
    oauthProviderParamsSchema,
    registerBodySchema,
    verifyEmailBodySchema,
} from './identity.validation.js';

/** Mounted under /api/v1. Refresh and logout read only the `rt` cookie, so they take no body. */
export const createAuthRouter = (): Router => {
    const router = Router();

    router.post('/auth/register', validate({ body: registerBodySchema }), authController.register);
    router.post(
        '/auth/verify-email',
        validate({ body: verifyEmailBodySchema }),
        authController.verifyEmail,
    );
    router.post('/auth/login', validate({ body: loginBodySchema }), authController.login);
    router.post('/auth/refresh', authController.refresh);
    router.post('/auth/logout', authController.logout);

    router.get(
        '/auth/oauth/:provider/start',
        validate({ params: oauthProviderParamsSchema }),
        authController.startOAuth,
    );
    router.get(
        '/auth/oauth/:provider/callback',
        validate({ params: oauthProviderParamsSchema, query: oauthCallbackQuerySchema }),
        authController.completeOAuth,
    );

    router.get('/me', requireAuth, authController.getMe);

    return router;
};
