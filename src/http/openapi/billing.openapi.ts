import type { ZodOpenApiPathsObject } from 'zod-openapi';

import {
    checkoutSchema,
    paymentCheckoutBodySchema,
    paymentPageSchema,
    paymentParamsSchema,
    razorpaySignatureHeaderSchema,
    razorpayWebhookEventSchema,
    subscriptionCheckoutBodySchema,
    subscriptionSchema,
    webhookAckSchema,
    webhookEndpointBodySchema,
    webhookEndpointSecretSchema,
} from '../../modules/billing/billing.validation.js';
import {
    bearerAuth,
    documentPendingSchema,
    downloadLinkSchema,
    errorResponses,
    idempotencyKeyHeaderSchema,
    idempotencyKeyReused,
    idempotentConflict,
    idempotentJsonResponse,
    jsonRequestBody,
    jsonResponse,
    pageQuerySchema,
    rateLimitHeaders,
    requestInProgress,
    routeError,
    signedInErrorResponses,
    successEnvelope,
} from './common.openapi.js';

// An empty list marks a route as public instead of leaving its security unstated.
const publicAccess: Array<Record<string, string[]>> = [];

const checkoutReuseRule =
    '201 = a new Razorpay order was created. 200 = an open order for the same amount was ' +
    'reused, so a repeated click never creates a second order. Only the signed gateway webhook ' +
    'marks a payment captured.';

const paymentPaths: ZodOpenApiPathsObject = {
    '/api/v1/payments/checkout': {
        post: {
            operationId: 'createPaymentCheckout',
            tags: ['Payments'],
            summary: 'Start a checkout that settles the balance owed to one operator',
            description:
                'Roles: CARRIER_DISPATCHER. The amount is the current balance, summed on the ' +
                `server. ${checkoutReuseRule}`,
            security: bearerAuth,
            requestParams: { header: idempotencyKeyHeaderSchema },
            requestBody: jsonRequestBody(paymentCheckoutBodySchema),
            responses: {
                '200': idempotentJsonResponse('Open order reused', checkoutSchema),
                '201': idempotentJsonResponse('New order created', checkoutSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': idempotentConflict(
                    'Nothing is owed (`NOTHING_DUE`) or a new charge landed during checkout ' +
                        '(`BALANCE_CHANGED`; call again for the new amount)',
                ),
                '422': idempotencyKeyReused,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/payments': {
        get: {
            operationId: 'listPayments',
            tags: ['Payments'],
            summary: 'Settlement payments, newest first (keyset pagination)',
            description:
                'Roles: CARRIER_DISPATCHER (payments it made), OPERATOR_ADMIN (payments it ' +
                'received). Pro plan payments appear on the subscription, not here.',
            security: bearerAuth,
            requestParams: { query: pageQuerySchema },
            responses: {
                '200': jsonResponse('One page of payments', paymentPageSchema),
                '400': errorResponses.validationFailed,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/payments/{id}/receipt': {
        get: {
            operationId: 'getPaymentReceipt',
            tags: ['Payments'],
            summary: 'Download link for the receipt PDF of a captured payment',
            description:
                'Roles: CARRIER_DISPATCHER, OPERATOR_ADMIN. 202 means the PDF is still being ' +
                'generated; retry after a few seconds.',
            security: bearerAuth,
            requestParams: { path: paymentParamsSchema },
            responses: {
                '200': jsonResponse('Presigned link', downloadLinkSchema),
                '202': jsonResponse('Still generating', documentPendingSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': routeError('The payment is not captured yet (`INVALID_STATE`)'),
                ...signedInErrorResponses,
            },
        },
    },
};

const subscriptionPaths: ZodOpenApiPathsObject = {
    '/api/v1/billing/checkout': {
        post: {
            operationId: 'createSubscriptionCheckout',
            tags: ['Billing'],
            summary: 'Start a checkout for one 30-day Pro period',
            description:
                'Roles: OPERATOR_ADMIN. Paying while Pro is active extends from the end of the ' +
                `latest paid period. ${checkoutReuseRule}`,
            security: bearerAuth,
            requestParams: { header: idempotencyKeyHeaderSchema },
            requestBody: jsonRequestBody(subscriptionCheckoutBodySchema),
            responses: {
                '200': idempotentJsonResponse('Open order reused', checkoutSchema),
                '201': idempotentJsonResponse('New order created', checkoutSchema),
                '400': errorResponses.validationFailed,
                '409': requestInProgress,
                '422': idempotencyKeyReused,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/billing/subscription': {
        get: {
            operationId: 'getSubscription',
            tags: ['Billing'],
            summary: 'Current plan, limits, usage and the saved webhook endpoint',
            description:
                'Roles: OPERATOR_ADMIN. The webhook endpoint shows its URL only; the signing ' +
                'secret is returned once by PUT /webhook-endpoint and never again.',
            security: bearerAuth,
            responses: {
                '200': jsonResponse('Plan and usage', subscriptionSchema),
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/webhook-endpoint': {
        put: {
            operationId: 'setWebhookEndpoint',
            tags: ['Billing'],
            summary: 'Save the outbound webhook URL and rotate its signing secret',
            description:
                'Roles: OPERATOR_ADMIN on the Pro plan. A URL whose host resolves to a private, ' +
                'loopback or link-local address is refused with 400.',
            security: bearerAuth,
            requestBody: jsonRequestBody(webhookEndpointBodySchema),
            responses: {
                '200': jsonResponse(
                    'Saved; the secret is shown only now',
                    webhookEndpointSecretSchema,
                ),
                '400': errorResponses.validationFailed,
                '402': errorResponses.paymentRequired,
                ...signedInErrorResponses,
            },
        },
        delete: {
            operationId: 'deleteWebhookEndpoint',
            tags: ['Billing'],
            summary: 'Stop outbound webhooks and forget the URL and secret',
            description: 'Roles: OPERATOR_ADMIN on the Pro plan. Also 204 when none was saved.',
            security: bearerAuth,
            responses: {
                '204': { description: 'Endpoint removed', headers: rateLimitHeaders },
                '402': errorResponses.paymentRequired,
                ...signedInErrorResponses,
            },
        },
    },
};

const gatewayWebhookPaths: ZodOpenApiPathsObject = {
    '/api/v1/webhooks/razorpay': {
        post: {
            operationId: 'receiveRazorpayWebhook',
            tags: ['Webhooks'],
            summary: 'Payment events pushed by Razorpay (not called by BayPulse clients)',
            description:
                'No login and no rate limit. The signature is checked with a constant-time ' +
                'compare over the raw body bytes before the JSON is parsed. Duplicates and ' +
                'ignored events answer 200 so the gateway stops retrying; a 5xx makes it retry.',
            security: publicAccess,
            requestParams: { header: razorpaySignatureHeaderSchema },
            requestBody: jsonRequestBody(razorpayWebhookEventSchema),
            responses: {
                '200': {
                    description: 'Accepted, including duplicates and ignored event types',
                    content: { 'application/json': { schema: successEnvelope(webhookAckSchema) } },
                },
                '400': routeError(
                    'Missing or invalid `X-Razorpay-Signature` (`VALIDATION_FAILED`)',
                ),
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
};

export const billingPaths: ZodOpenApiPathsObject = {
    ...paymentPaths,
    ...subscriptionPaths,
    ...gatewayWebhookPaths,
};
