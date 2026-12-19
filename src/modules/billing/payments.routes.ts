import { Router } from 'express';

import { UserRole } from '../../generated/prisma/enums.js';
import { pageQuerySchema } from '../../http/openapi/common.openapi.js';
import { validate } from '../../http/validate.js';
import { idempotency } from '../../infra/redis/idempotency.middleware.js';
import { getCallerOrgId, requireAuth, requireRole } from '../identity/auth.middleware.js';
import { paymentCheckoutBodySchema, paymentParamsSchema } from './billing.validation.js';
import { rateLimitCaller } from './entitlements.middleware.js';
import * as paymentsController from './payments.controller.js';

/**
 * Mounted under /api/v1. Carriers pay, operator admins see what they received; gate clerks never
 * handle money. The Razorpay webhook is not here: it is mounted in app.ts before express.json().
 */
export const createPaymentsRouter = (): Router => {
    const router = Router();
    const dispatcher = requireRole(UserRole.CARRIER_DISPATCHER);
    const moneyViewers = requireRole(UserRole.OPERATOR_ADMIN, UserRole.CARRIER_DISPATCHER);

    router.post(
        '/payments/checkout',
        requireAuth,
        rateLimitCaller,
        dispatcher,
        idempotency(getCallerOrgId),
        validate({ body: paymentCheckoutBodySchema }),
        paymentsController.createCheckout,
    );
    router.get(
        '/payments',
        requireAuth,
        rateLimitCaller,
        moneyViewers,
        validate({ query: pageQuerySchema }),
        paymentsController.listPayments,
    );
    router.get(
        '/payments/:id/receipt',
        requireAuth,
        rateLimitCaller,
        moneyViewers,
        validate({ params: paymentParamsSchema }),
        paymentsController.getReceipt,
    );

    return router;
};
