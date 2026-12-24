import { Router } from 'express';

import { UserRole } from '../../generated/prisma/enums.js';
import { validate } from '../../http/validate.js';
import { idempotency } from '../../infra/redis/idempotency.middleware.js';
import { getCallerOrgId, requireAuth, requireRole } from '../identity/auth.middleware.js';
import { blockDemoAccounts } from '../identity/demo.middleware.js';
import * as billingController from './billing.controller.js';
import { subscriptionCheckoutBodySchema, webhookEndpointBodySchema } from './billing.validation.js';
import { rateLimitCaller, requireFeature } from './entitlements.middleware.js';

/** Mounted under /api/v1. Only operator admins manage the plan and the outbound webhook. */
export const createBillingRouter = (): Router => {
    const router = Router();
    const operatorAdmin = requireRole(UserRole.OPERATOR_ADMIN);
    const proOnly = requireFeature('outboundWebhooks');

    router.post(
        '/billing/checkout',
        requireAuth,
        rateLimitCaller,
        operatorAdmin,
        idempotency(getCallerOrgId),
        validate({ body: subscriptionCheckoutBodySchema }),
        billingController.createSubscriptionCheckout,
    );
    router.get(
        '/billing/subscription',
        requireAuth,
        rateLimitCaller,
        operatorAdmin,
        billingController.getSubscription,
    );
    router.put(
        '/webhook-endpoint',
        requireAuth,
        rateLimitCaller,
        operatorAdmin,
        blockDemoAccounts,
        proOnly,
        validate({ body: webhookEndpointBodySchema }),
        billingController.saveWebhookEndpoint,
    );
    router.delete(
        '/webhook-endpoint',
        requireAuth,
        rateLimitCaller,
        operatorAdmin,
        blockDemoAccounts,
        proOnly,
        billingController.deleteWebhookEndpoint,
    );

    return router;
};
