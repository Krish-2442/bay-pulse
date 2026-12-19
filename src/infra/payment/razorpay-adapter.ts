import { z } from 'zod';

import { AppError } from '../../shared/app-error.js';
import { createLogger } from '../../shared/logger.js';
import type { CreateOrderInput, GatewayOrder, PaymentGateway } from './payment-adapter.js';

export interface RazorpaySettings {
    keyId: string;
    keySecret: string;
    baseUrl?: string;
    timeoutMs?: number;
}

/** The global fetch fits this shape; tests pass a fake instead of patching globals. */
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export const RAZORPAY_API_BASE = 'https://api.razorpay.com/v1';
export const ORDER_TIMEOUT_MS = 10_000;

// Only the fields we act on; Razorpay may add more at any time.
const orderResponseSchema = z.object({
    id: z.string().min(1).max(40),
    amount: z.int(),
    currency: z.string(),
});

const logger = createLogger('payments');

const gatewayUnavailable = (): AppError => {
    const message = 'The payment gateway is temporarily unavailable, try again shortly';
    return new AppError('DEPENDENCY_UNAVAILABLE', message, 503);
};

const describeFailure = (error: unknown): string => {
    if (error instanceof Error && error.name === 'TimeoutError') {
        return 'timed out';
    }

    return 'unreachable';
};

const sendOrderRequest = async (
    settings: RazorpaySettings,
    fetchFn: FetchFn,
    input: CreateOrderInput,
): Promise<Response> => {
    const credentials = Buffer.from(`${settings.keyId}:${settings.keySecret}`).toString('base64');
    const url = `${settings.baseUrl ?? RAZORPAY_API_BASE}/orders`;

    try {
        return await fetchFn(url, {
            method: 'POST',
            headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                amount: input.amountPaise,
                currency: 'INR',
                receipt: input.receipt,
            }),
            // Bounded: checkout holds an Idempotency-Key claim while it waits.
            signal: AbortSignal.timeout(settings.timeoutMs ?? ORDER_TIMEOUT_MS),
        });
    } catch (error) {
        logger.warn({ err: error, reason: describeFailure(error) }, 'Razorpay order call failed');
        throw gatewayUnavailable();
    }
};

const readOrder = async (response: Response, input: CreateOrderInput): Promise<GatewayOrder> => {
    let body: unknown;

    try {
        body = await response.json();
    } catch (error) {
        logger.error({ err: error }, 'Razorpay order response was not JSON');
        throw gatewayUnavailable();
    }

    const parsed = orderResponseSchema.safeParse(body);

    if (!parsed.success) {
        logger.error(
            { issues: parsed.error.issues },
            'Razorpay order response has an unexpected shape',
        );
        throw gatewayUnavailable();
    }

    // The browser pays this order, so it must charge exactly what we computed.
    if (parsed.data.amount !== input.amountPaise || parsed.data.currency !== 'INR') {
        logger.error(
            { orderId: parsed.data.id },
            'Razorpay order amount does not match the request',
        );
        throw gatewayUnavailable();
    }

    return { orderId: parsed.data.id };
};

/** Razorpay Orders API over native fetch with HTTP Basic auth (key id : key secret). */
export const createRazorpayGateway = (
    settings: RazorpaySettings,
    fetchFn: FetchFn = fetch,
): PaymentGateway => {
    return {
        name: 'razorpay',
        createOrder: async (input: CreateOrderInput): Promise<GatewayOrder> => {
            const response = await sendOrderRequest(settings, fetchFn, input);

            if (!response.ok) {
                // 429 and 5xx are transient; 401/400 mean bad keys or a bad request (our fault).
                const transient = response.status === 429 || response.status >= 500;
                const level = transient ? 'warn' : 'error';
                logger[level]({ status: response.status }, 'Razorpay refused the order');
                throw gatewayUnavailable();
            }

            return readOrder(response, input);
        },
    };
};
