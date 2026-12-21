import type { Checkout } from './moneyQueries';

interface RazorpayOptions {
    key: string;
    amount: number;
    currency: 'INR';
    order_id: string;
    name: string;
    description: string;
    handler: () => void;
    modal: { ondismiss: () => void };
}

interface RazorpayInstance {
    open: () => void;
}

export type RazorpayConstructor = new (options: RazorpayOptions) => RazorpayInstance;

export interface CheckoutCallbacks {
    onPaid: () => void;
    onDismiss: () => void;
}

declare global {
    interface Window {
        Razorpay?: RazorpayConstructor;
    }
}

const CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';
const SCRIPT_TIMEOUT_MS = 15_000;
const STUB_ORDER_PREFIX = 'order_stub_';
// The key id that .env.example ships with; Razorpay would reject it
const PLACEHOLDER_KEY_ID = 'rzp_test_replace_me';

let checkoutScript: Promise<RazorpayConstructor> | null = null;

/** A local stub order has no Razorpay window to open; only a signed webhook settles it. */
export function isStubCheckout(checkout: Checkout): boolean {
    return checkout.orderId.startsWith(STUB_ORDER_PREFIX) || checkout.keyId === PLACEHOLDER_KEY_ID;
}

function injectCheckoutScript(): Promise<RazorpayConstructor> {
    return new Promise((resolve, reject) => {
        if (window.Razorpay !== undefined) {
            resolve(window.Razorpay);
            return;
        }

        const script = document.createElement('script');
        script.src = CHECKOUT_SCRIPT_URL;
        script.async = true;

        function fail(message: string): void {
            window.clearTimeout(timer);
            script.remove();
            reject(new Error(message));
        }

        const timer = window.setTimeout(
            () => fail('Razorpay Checkout took too long to load. Try again.'),
            SCRIPT_TIMEOUT_MS,
        );

        script.onload = () => {
            window.clearTimeout(timer);

            if (window.Razorpay === undefined) {
                fail('Razorpay Checkout did not start. Try again.');
                return;
            }

            resolve(window.Razorpay);
        };
        script.onerror = () => fail('Could not load Razorpay Checkout. Check your connection.');

        document.head.append(script);
    });
}

/** Loads checkout.js once, on the first real payment; pages that never pay never fetch it. */
export function loadRazorpayCheckout(): Promise<RazorpayConstructor> {
    if (checkoutScript === null) {
        checkoutScript = injectCheckoutScript().catch((error: unknown) => {
            // Not cached on failure, so the next Pay click can try again
            checkoutScript = null;
            throw error;
        });
    }

    return checkoutScript;
}

export function openRazorpayCheckout(
    Razorpay: RazorpayConstructor,
    checkout: Checkout,
    operatorName: string,
    callbacks: CheckoutCallbacks,
): void {
    const instance = new Razorpay({
        key: checkout.keyId,
        amount: checkout.amountPaise,
        currency: 'INR',
        order_id: checkout.orderId,
        name: 'BayPulse',
        description: `Balance with ${operatorName}`,
        // A success callback in the browser is only a hint; the webhook is what captures the payment
        handler: callbacks.onPaid,
        modal: { ondismiss: callbacks.onDismiss },
    });

    instance.open();
}
