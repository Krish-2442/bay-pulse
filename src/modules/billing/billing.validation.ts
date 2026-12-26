import { z } from 'zod';

import { PaymentMethod, PaymentStatus, PlanCode } from '../../generated/prisma/enums.js';
import { idSchema, pageOf, timestampSchema } from '../../http/openapi/common.openapi.js';

// Mirrors payments_amount_positive_check (> 0) and stays inside PostgreSQL INTEGER.
export const positivePaiseSchema = z.int().min(1).max(2_147_483_647);

// Razorpay ids (order_..., pay_...) are stored in varchar(40) columns.
const gatewayIdSchema = z.string().min(1).max(40);

export const paymentParamsSchema = z.strictObject({
    id: idSchema,
});

export const paymentCheckoutBodySchema = z
    .strictObject({
        operatorOrgId: idSchema.meta({
            description: 'The operator whose balance the carrier is settling',
        }),
    })
    .meta({ id: 'PaymentCheckoutRequest' });

export const subscriptionCheckoutBodySchema = z
    .strictObject({
        plan: z.enum(PlanCode),
    })
    .meta({ id: 'SubscriptionCheckoutRequest' });

export const checkoutSchema = z
    .strictObject({
        paymentId: idSchema,
        orderId: gatewayIdSchema.meta({
            description: 'Razorpay order id to open in Checkout.js',
            example: 'order_PK3mX9aLq2vB7c',
        }),
        amountPaise: positivePaiseSchema.meta({
            description: 'Computed on the server; the client never sends an amount',
            example: 245000,
        }),
        keyId: z.string().meta({
            description: 'Public Razorpay key id for Checkout.js (never the key secret)',
            example: 'rzp_test_1DP5mmOlF5G5ag',
        }),
    })
    .meta({
        id: 'Checkout',
        description: 'Everything the browser needs to open Razorpay Checkout',
    });

export const paymentSchema = z
    .strictObject({
        id: idSchema,
        appointmentId: idSchema.meta({
            description: 'Settlement anchor: the newest unsettled appointment at checkout time',
        }),
        operatorOrgId: idSchema,
        operatorName: z.string(),
        carrierOrgId: idSchema,
        carrierName: z.string(),
        amountPaise: positivePaiseSchema.meta({ example: 245000 }),
        status: z.enum(PaymentStatus),
        method: z.enum(PaymentMethod).nullable().meta({ description: 'Set once captured' }),
        gatewayOrderId: gatewayIdSchema,
        gatewayPaymentId: gatewayIdSchema.nullable().meta({ description: 'Set once captured' }),
        createdAt: timestampSchema,
        capturedAt: timestampSchema.nullable().meta({
            description: 'Database timestamp saved when the capture is recorded; null until then',
        }),
    })
    .meta({ id: 'Payment', description: 'A carrier settlement payment to one operator' });

export const paymentPageSchema = pageOf(paymentSchema).meta({ id: 'PaymentPage' });

export const billingPeriodSchema = z
    .strictObject({
        startsAt: timestampSchema,
        endsAt: timestampSchema,
    })
    .meta({ id: 'BillingPeriod' });

export const planLimitsSchema = z
    .strictObject({
        requestsPerMinute: z.int().min(1).meta({ example: 60 }),
        bookingHorizonDays: z.int().min(1).meta({ example: 7 }),
        facilities: z.int().min(1).nullable().meta({ description: 'Null = unlimited', example: 1 }),
        activeDoorsPerFacility: z
            .int()
            .min(1)
            .nullable()
            .meta({ description: 'Null = unlimited', example: 4 }),
    })
    .meta({ id: 'PlanLimits' });

export const planUsageSchema = z
    .strictObject({
        facilities: z.int().min(0),
        activeDoors: z.int().min(0).meta({ description: 'Active doors across all facilities' }),
    })
    .meta({ id: 'PlanUsage' });

export const planFeaturesSchema = z
    .strictObject({
        outboundWebhooks: z.boolean(),
        monthlyStatements: z.boolean(),
    })
    .meta({ id: 'PlanFeatures' });

// Read-side view of the saved endpoint: the signing secret is only ever returned by the PUT.
export const webhookEndpointSummarySchema = z
    .strictObject({
        url: z.url(),
        hasSecret: z.boolean().meta({
            description: 'True while a signing secret is stored; the secret is never read back',
        }),
    })
    .meta({ id: 'WebhookEndpoint' });

export const subscriptionSchema = z
    .strictObject({
        plan: z.enum(['FREE', 'PRO']).meta({ description: 'The tier in effect right now' }),
        status: z.enum(['NONE', 'ACTIVE', 'EXPIRED']).meta({
            description:
                'Derived from the paid periods and the clock: NONE = never paid, ACTIVE = a paid ' +
                'period covers now, EXPIRED = the latest paid period has ended',
        }),
        currentPeriod: billingPeriodSchema
            .nullable()
            .meta({ description: 'The paid Pro period that covers now' }),
        paidThrough: timestampSchema.nullable().meta({
            description:
                'End of the latest paid period; later than currentPeriod after early renewal',
        }),
        pricePaise: positivePaiseSchema.meta({
            description: 'Price of one 30-day Pro period',
            example: 299900,
        }),
        limits: planLimitsSchema,
        usage: planUsageSchema,
        features: planFeaturesSchema,
        webhookEndpoint: webhookEndpointSummarySchema
            .nullable()
            .meta({ description: 'Null when no outbound webhook endpoint is saved' }),
    })
    .meta({ id: 'Subscription' });

// https and public addresses are enforced by the SSRF guard at runtime; http serves local receivers.
export const webhookEndpointBodySchema = z
    .strictObject({
        url: z
            .url({ protocol: /^https?$/ })
            .max(2048)
            .meta({ example: 'https://tms.example.com/hooks/baypulse' }),
    })
    .meta({ id: 'WebhookEndpointRequest' });

export const webhookEndpointSecretSchema = z
    .strictObject({
        url: z.url(),
        secret: z.string().meta({
            description:
                'HMAC-SHA256 signing secret. Returned only in this response; every PUT rotates it',
        }),
    })
    .meta({ id: 'WebhookEndpointSecret' });

export const razorpaySignatureHeaderSchema = z.object({
    'X-Razorpay-Signature': z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .meta({
            description: 'Hex HMAC-SHA256 of the raw request body, keyed with the webhook secret',
        }),
});

// Documentation only: the signature is verified over the raw bytes before any JSON parsing.
export const razorpayWebhookEventSchema = z
    .looseObject({
        event: z.string().meta({ example: 'payment.captured' }),
        payload: z.record(z.string(), z.unknown()),
    })
    .meta({
        id: 'RazorpayWebhookEvent',
        description: 'Razorpay event body; event types BayPulse does not handle are acknowledged',
    });

export const webhookAckSchema = z
    .strictObject({
        received: z.literal(true),
    })
    .meta({ id: 'WebhookAck' });

export type PaymentParams = z.infer<typeof paymentParamsSchema>;
export type PaymentCheckoutBody = z.infer<typeof paymentCheckoutBodySchema>;
export type SubscriptionCheckoutBody = z.infer<typeof subscriptionCheckoutBodySchema>;
export type Checkout = z.infer<typeof checkoutSchema>;
export type Payment = z.infer<typeof paymentSchema>;
export type PaymentPage = z.infer<typeof paymentPageSchema>;
export type Subscription = z.infer<typeof subscriptionSchema>;
export type WebhookEndpointSummary = z.infer<typeof webhookEndpointSummarySchema>;
export type WebhookEndpointBody = z.infer<typeof webhookEndpointBodySchema>;
export type WebhookEndpointSecret = z.infer<typeof webhookEndpointSecretSchema>;
export type RazorpayWebhookEvent = z.infer<typeof razorpayWebhookEventSchema>;
