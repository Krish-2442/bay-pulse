import { randomBytes } from 'node:crypto';

import { env } from '../../config/env.js';
import { signWebhookBody } from './payment-adapter.js';

export type CaptureEventName = 'payment.captured' | 'order.paid';

export interface SimulatedCapture {
    orderId: string;
    amountPaise: number;
    event?: CaptureEventName;
    gatewayPaymentId?: string;
    currency?: string;
    method?: string;
}

/** Exactly what goes on the wire: the body string and the signature computed over it. */
export interface SignedWebhook {
    body: string;
    signature: string;
}

export const newGatewayPaymentId = (): string => `pay_sim_${randomBytes(7).toString('hex')}`;

/** The subset of a Razorpay event body that BayPulse reads, in Razorpay's field names. */
export const buildCaptureEvent = (capture: SimulatedCapture): object => {
    const payment = {
        entity: {
            id: capture.gatewayPaymentId ?? newGatewayPaymentId(),
            entity: 'payment',
            order_id: capture.orderId,
            amount: capture.amountPaise,
            currency: capture.currency ?? 'INR',
            status: 'captured',
            method: capture.method ?? 'upi',
        },
    };
    const event = capture.event ?? 'payment.captured';
    const payload =
        event === 'order.paid'
            ? { payment, order: { entity: { id: capture.orderId } } }
            : { payment };

    return {
        entity: 'event',
        event,
        contains: Object.keys(payload),
        payload,
        created_at: Math.floor(Date.now() / 1000),
    };
};

/** Signs like Razorpay does, for tests and local demos without a public webhook URL. */
export const signedWebhook = (
    event: object,
    secret: string = env.RAZORPAY_WEBHOOK_SECRET,
): SignedWebhook => {
    const body = JSON.stringify(event);
    return { body, signature: signWebhookBody(body, secret) };
};

export const signedCaptureWebhook = (capture: SimulatedCapture): SignedWebhook => {
    return signedWebhook(buildCaptureEvent(capture));
};
