import type { Request, Response } from 'express';

import type { ValidatedInput } from '../../http/validate.js';
import { getAuth, getCallerOrgId } from '../identity/auth.middleware.js';
import type { PaymentCheckoutBody, PaymentParams } from './billing.validation.js';
import * as paymentsService from './payments.service.js';

type CheckoutInput = ValidatedInput<PaymentCheckoutBody>;
type ListInput = ValidatedInput<unknown, paymentsService.PageQuery>;
type ReceiptInput = ValidatedInput<unknown, unknown, PaymentParams>;

export const createCheckout = async (_req: Request, res: Response): Promise<void> => {
    const carrierOrgId = getCallerOrgId(res);
    const { body } = res.locals.input as CheckoutInput;

    const result = await paymentsService.createCheckout(carrierOrgId, body);

    res.status(result.created ? 201 : 200).json({ success: true, data: result.checkout });
};

export const listPayments = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { query } = res.locals.input as ListInput;

    const page = await paymentsService.listPayments(auth, query);

    res.status(200).json({ success: true, data: page });
};

export const getReceipt = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { params } = res.locals.input as ReceiptInput;

    const download = await paymentsService.getReceiptDownload(auth, params.id);

    if (!download.ready) {
        res.status(202).json({ success: true, data: { status: 'GENERATING' } });
        return;
    }

    res.status(200).json({
        success: true,
        data: { url: download.url, expiresIn: download.expiresIn },
    });
};
