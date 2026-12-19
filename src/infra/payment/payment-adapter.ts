import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { env } from '../../config/env.js';
import { createRazorpayGateway } from './razorpay-adapter.js';

export interface CreateOrderInput {
    amountPaise: number;
    /** Our own reference, stored by the gateway with the order: the payment id. */
    receipt: string;
}

export interface GatewayOrder {
    orderId: string;
}

/** The only thing checkout needs from a gateway; the webhook side is plain HMAC below. */
export interface PaymentGateway {
    readonly name: 'stub' | 'razorpay';
    createOrder(input: CreateOrderInput): Promise<GatewayOrder>;
}

export interface GatewaySettings {
    PAYMENT_GATEWAY: 'stub' | 'razorpay';
    RAZORPAY_KEY_ID: string;
    RAZORPAY_KEY_SECRET: string;
}

export const RAZORPAY_SIGNATURE_HEADER = 'X-Razorpay-Signature';

// SHA-256 output is 32 bytes, so a valid header is exactly 64 lowercase hex characters.
const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/;

/** Hex HMAC-SHA256 of the exact bytes, the scheme Razorpay uses for X-Razorpay-Signature. */
export const signWebhookBody = (rawBody: Buffer | string, secret: string): string => {
    return createHmac('sha256', secret).update(rawBody).digest('hex');
};

/**
 * Never throws. The shape check runs first because Buffer.from(text, 'hex') silently drops
 * non-hex input, and timingSafeEqual throws a RangeError when the two lengths differ.
 */
export const verifyWebhookSignature = (
    rawBody: Buffer,
    signature: string | undefined,
    secret: string,
): boolean => {
    if (signature === undefined || !SIGNATURE_PATTERN.test(signature)) {
        return false;
    }

    const expected = Buffer.from(signWebhookBody(rawBody, secret), 'hex');
    const received = Buffer.from(signature, 'hex');

    if (expected.length !== received.length) {
        return false;
    }

    // Constant time: a plain === stops at the first different byte and leaks where it was.
    return timingSafeEqual(expected, received);
};

/**
 * Local and test gateway: no network, and the same payment always gets the same order id, so a
 * retried checkout or a rerun test is reproducible. 11 + 24 characters fit varchar(40).
 */
export const createStubGateway = (): PaymentGateway => {
    return {
        name: 'stub',
        createOrder: async (input: CreateOrderInput): Promise<GatewayOrder> => {
            const digest = createHash('sha256').update(input.receipt).digest('hex');
            return { orderId: `order_stub_${digest.slice(0, 24)}` };
        },
    };
};

export const createPaymentGateway = (settings: GatewaySettings): PaymentGateway => {
    if (settings.PAYMENT_GATEWAY === 'razorpay') {
        return createRazorpayGateway({
            keyId: settings.RAZORPAY_KEY_ID,
            keySecret: settings.RAZORPAY_KEY_SECRET,
        });
    }

    return createStubGateway();
};

export const paymentGateway: PaymentGateway = createPaymentGateway(env);
