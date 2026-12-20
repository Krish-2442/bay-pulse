import type { Request, Response } from 'express';

import type { ValidatedInput } from '../../http/validate.js';
import { getCallerOrgId } from '../identity/auth.middleware.js';
import type { WebhookEndpointBody } from './billing.validation.js';
import * as subscriptionsService from './subscriptions.service.js';
import * as webhooksService from './webhooks.service.js';

type EndpointInput = ValidatedInput<WebhookEndpointBody>;

export const createSubscriptionCheckout = async (_req: Request, res: Response): Promise<void> => {
    const operatorOrgId = getCallerOrgId(res);

    const result = await subscriptionsService.createSubscriptionCheckout(operatorOrgId);

    res.status(result.created ? 201 : 200).json({ success: true, data: result.checkout });
};

export const getSubscription = async (_req: Request, res: Response): Promise<void> => {
    const operatorOrgId = getCallerOrgId(res);

    const subscription = await subscriptionsService.getSubscription(operatorOrgId);

    res.status(200).json({ success: true, data: subscription });
};

export const saveWebhookEndpoint = async (_req: Request, res: Response): Promise<void> => {
    const operatorOrgId = getCallerOrgId(res);
    const { body } = res.locals.input as EndpointInput;

    const saved = await webhooksService.saveWebhookEndpoint(operatorOrgId, body);

    // The secret is in this body exactly once, so no proxy or browser may keep a copy.
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ success: true, data: saved });
};

export const deleteWebhookEndpoint = async (_req: Request, res: Response): Promise<void> => {
    const operatorOrgId = getCallerOrgId(res);

    await webhooksService.deleteWebhookEndpoint(operatorOrgId);

    res.status(204).end();
};
