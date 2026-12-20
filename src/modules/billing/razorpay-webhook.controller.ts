import type { Request, Response } from 'express';
import { z } from 'zod';

import { env } from '../../config/env.js';
import {
    RAZORPAY_SIGNATURE_HEADER,
    verifyWebhookSignature,
} from '../../infra/payment/payment-adapter.js';
import { AppError } from '../../shared/app-error.js';
import { createLogger } from '../../shared/logger.js';
import {
    capturePayment,
    findOrderKind,
    runCaptureSideEffects,
    type GatewayCapture,
} from './payments.service.js';
import {
    captureSubscriptionPayment,
    runSubscriptionCaptureSideEffects,
} from './subscriptions.service.js';

export const RAZORPAY_WEBHOOK_PATH = '/api/v1/webhooks/razorpay';

// Both events carry the same payment entity; whichever arrives second is a duplicate.
const CAPTURE_EVENTS = ['payment.captured', 'order.paid'] as const;

const gatewayIdSchema = z.string().min(1).max(40);

const eventNameSchema = z.object({ event: z.string() });

const captureEventSchema = z.object({
    event: z.enum(CAPTURE_EVENTS),
    payload: z.object({
        payment: z.object({
            entity: z.object({
                id: gatewayIdSchema,
                order_id: gatewayIdSchema,
                amount: z.int().positive(),
                currency: z.string(),
                method: z.string(),
            }),
        }),
    }),
});

const logger = createLogger('razorpay-webhook');

const isCaptureEvent = (event: string): boolean => {
    return CAPTURE_EVENTS.some((name) => name === event);
};

const parseBody = (rawBody: Buffer): unknown => {
    try {
        return JSON.parse(rawBody.toString('utf8'));
    } catch {
        throw new AppError('VALIDATION_FAILED', 'Webhook body is not valid JSON', 400);
    }
};

const acknowledge = (res: Response): void => {
    res.status(200).json({ success: true, data: { received: true } });
};

/**
 * One signed route for both kinds of order: the order id says whether the money settles a
 * carrier balance or pays for an operator's Pro period. Side effects run only on a real change.
 */
const handleCapture = async (capture: GatewayCapture): Promise<string> => {
    const kind = await findOrderKind(capture.orderId);

    if (kind === null) {
        logger.warn({ orderId: capture.orderId }, 'Capture for an order BayPulse never created');
        return 'ignored';
    }

    if (kind === 'subscription') {
        const result = await captureSubscriptionPayment(capture);

        if (result.outcome === 'captured') {
            await runSubscriptionCaptureSideEffects(result.period);
        }

        return `subscription ${result.outcome}`;
    }

    const result = await capturePayment(capture);

    if (result.outcome === 'captured') {
        await runCaptureSideEffects(result.target);
    }

    return `settlement ${result.outcome}`;
};

/**
 * Mounted with express.raw() above express.json(), so req.body is the exact Buffer Razorpay
 * signed. Any 2xx stops Razorpay retrying; a 5xx (database down) makes it retry later.
 */
export const receiveRazorpayWebhook = async (req: Request, res: Response): Promise<void> => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const signature = req.get(RAZORPAY_SIGNATURE_HEADER);

    // Verified before JSON.parse: parsing and re-serializing would change the signed bytes.
    if (!verifyWebhookSignature(rawBody, signature, env.RAZORPAY_WEBHOOK_SECRET)) {
        const message = `Missing or invalid ${RAZORPAY_SIGNATURE_HEADER}`;
        throw new AppError('VALIDATION_FAILED', message, 400, {
            header: RAZORPAY_SIGNATURE_HEADER,
        });
    }

    const body = parseBody(rawBody);
    const named = eventNameSchema.safeParse(body);
    const eventName = named.success ? named.data.event : null;
    const eventId = req.get('X-Razorpay-Event-Id');

    if (eventName === null || !isCaptureEvent(eventName)) {
        logger.info({ eventId, event: eventName }, 'Webhook event acknowledged, not handled');
        acknowledge(res);
        return;
    }

    const parsed = captureEventSchema.safeParse(body);

    // Signed by Razorpay but not the shape we expect: retrying would never fix it, so log loudly.
    if (!parsed.success) {
        logger.error(
            { eventId, issues: parsed.error.issues },
            'Capture event has an unexpected shape',
        );
        acknowledge(res);
        return;
    }

    const entity = parsed.data.payload.payment.entity;
    const outcome = await handleCapture({
        orderId: entity.order_id,
        gatewayPaymentId: entity.id,
        amountPaise: entity.amount,
        currency: entity.currency,
        method: entity.method,
    });

    logger.info({ eventId, orderId: entity.order_id, outcome }, 'Capture handled');
    acknowledge(res);
};
