import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { UserRole } from '../../generated/prisma/enums.js';
import { rateLimit, type RateLimitRule } from '../../infra/redis/rate-limit.middleware.js';
import { AppError } from '../../shared/app-error.js';
import { getAuth, getCallerEntitlements } from '../identity/auth.middleware.js';
import { getEntitlements, type Feature } from './entitlements.service.js';

/**
 * Finds the operator organization that owns the facility in the URL. Rate limiting runs before
 * validate(), so a resolver must treat req.params as untrusted input.
 */
export type OperatorOrgResolver = (req: Request) => Promise<string>;

export const USER_LIMIT_PER_MINUTE = 60;

const callerRule = (res: Response): RateLimitRule => {
    const auth = getAuth(res);

    // Platform admins and users still onboarding have no organization budget to share.
    if (auth.orgId === null) {
        return { key: `rl:user:${auth.userId}`, limit: USER_LIMIT_PER_MINUTE };
    }

    // Free operators get 60 and Pro operators 600; carriers never subscribe, so they get 60.
    const { limits } = getCallerEntitlements(res);
    return { key: `rl:${auth.orgId}`, limit: limits.requestsPerMinute };
};

const facilityRule = async (
    req: Request,
    res: Response,
    resolveOperatorOrgId: OperatorOrgResolver,
): Promise<RateLimitRule> => {
    const auth = getAuth(res);

    if (auth.role !== UserRole.CARRIER_DISPATCHER || auth.orgId === null) {
        return callerRule(res);
    }

    const operatorOrgId = await resolveOperatorOrgId(req);
    const operator = await getEntitlements(operatorOrgId);

    if (operator === null) {
        throw new AppError('NOT_FOUND', 'Resource not found', 404);
    }

    // The facility owner's plan sets the limit (decision 8.4 A), and one counter per pair means
    // polling one warehouse never spends the carrier's budget at another.
    return { key: `rl:${auth.orgId}:${operatorOrgId}`, limit: operator.limits.requestsPerMinute };
};

/** Per organization (limit from its plan), or per user for callers without an organization. */
export const rateLimitCaller: RequestHandler = rateLimit(async (_req, res) => callerRule(res));

/** Facility routes: carriers spend a per-(carrier, operator) budget set by the operator's plan. */
export const rateLimitFacility = (resolveOperatorOrgId: OperatorOrgResolver): RequestHandler => {
    return rateLimit((req, res) => facilityRule(req, res, resolveOperatorOrgId));
};

/** Lets the request through only when the caller's organization is on the Pro plan. */
export const requireFeature = (feature: Feature): RequestHandler => {
    return (_req: Request, res: Response, next: NextFunction): void => {
        const { orgId } = getAuth(res);

        if (orgId === null) {
            throw new AppError('FORBIDDEN', 'Your role does not allow this action', 403);
        }

        if (getCallerEntitlements(res).plan !== 'PRO') {
            const message = 'This feature requires the Pro plan';
            throw new AppError('PRO_PLAN_REQUIRED', message, 402, { feature });
        }

        next();
    };
};
