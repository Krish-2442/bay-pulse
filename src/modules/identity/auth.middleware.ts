import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { OrgStatus, UserRole } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { AppError } from '../../shared/app-error.js';
import { getEntitlements, type Entitlements } from '../billing/entitlements.service.js';
import { verifyAccessToken, type AccessClaims } from './token.service.js';

/** Whether a service call only reads tenant data or changes it. */
export type AccessMode = 'read' | 'write';

/** What a user belongs to right now, as opposed to when their token was signed. */
export interface Membership {
    organizationId: string | null;
    role: UserRole | null;
}

export type MembershipLookup = (userId: string) => Promise<Membership | null>;

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

/** The verified caller of the current request. Throws if requireAuth did not run first. */
export const getAuth = (res: Response): AccessClaims => {
    const auth = res.locals.auth as AccessClaims | undefined;

    if (auth === undefined) {
        throw new Error('requireAuth must run before this handler');
    }

    return auth;
};

/** Entitlements of the caller's organization, loaded once per request by requireAuth. */
export const getCallerEntitlements = (res: Response): Entitlements => {
    const entitlements = res.locals.entitlements as Entitlements | undefined;

    if (entitlements === undefined) {
        throw new Error('requireAuth must run first, for a caller who belongs to an organization');
    }

    return entitlements;
};

/** The caller's organization: the scope of idempotency keys on organization routes. */
export const getCallerOrgId = (res: Response): string => {
    const { orgId } = getAuth(res);

    if (orgId === null) {
        throw new AppError('FORBIDDEN', 'Your role does not allow this action', 403);
    }

    return orgId;
};

const findMembership: MembershipLookup = (userId) => {
    return prisma.user.findUnique({
        where: { id: userId },
        select: { organizationId: true, role: true },
    });
};

const assertCurrentMembership = async (
    claims: AccessClaims,
    lookup: MembershipLookup,
): Promise<void> => {
    const membership = await lookup(claims.userId);

    // 401 rather than 403: the client then refreshes, and a member who only changed organization
    // or role gets a correct token without signing in again.
    if (
        membership === null ||
        membership.organizationId !== claims.orgId ||
        membership.role !== claims.role
    ) {
        throw new AppError('UNAUTHENTICATED', 'Your access has changed; sign in again', 401);
    }
};

const authenticate = async (
    req: Request,
    res: Response,
    lookup: MembershipLookup,
): Promise<void> => {
    const token = BEARER_PATTERN.exec(req.headers.authorization ?? '')?.[1];

    if (token === undefined) {
        throw new AppError('UNAUTHENTICATED', 'Missing bearer token', 401);
    }

    const claims = await verifyAccessToken(token);

    // A token outlives a removal by up to 15 minutes; one primary-key read ends access at once.
    await assertCurrentMembership(claims, lookup);

    // Suspension applies on the very next request instead of when the 15-minute token expires.
    if (claims.orgId !== null) {
        const entitlements = await getEntitlements(claims.orgId);

        if (entitlements === null) {
            throw new AppError('UNAUTHENTICATED', 'Organization no longer exists', 401);
        }

        if (entitlements.status === OrgStatus.SUSPENDED) {
            throw new AppError('ORG_SUSPENDED', 'Your organization is suspended', 403);
        }

        // Read once here; the rate limiter and requireFeature reuse it without another round trip.
        res.locals.entitlements = entitlements;
    }

    res.locals.auth = claims;
};

export const createRequireAuth = (lookup: MembershipLookup): RequestHandler => {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        await authenticate(req, res, lookup);
        next();
    };
};

export const requireAuth: RequestHandler = createRequireAuth(findMembership);

export const requireRole = (...allowedRoles: UserRole[]) => {
    return (_req: Request, res: Response, next: NextFunction): void => {
        const { role } = getAuth(res);

        // Users still onboarding have no role, so they never pass a role check.
        if (role === null || !allowedRoles.includes(role)) {
            throw new AppError('FORBIDDEN', 'Your role does not allow this action', 403);
        }

        next();
    };
};

/**
 * Throws 404 unless the caller belongs to one of the organizations that own the record. Another
 * tenant's record must look exactly like a missing one, so ids cannot be probed with 403 vs 404.
 * Platform admins may read every tenant's records but never change them.
 */
export const assertTenantAccess = (
    auth: AccessClaims,
    ownerOrgIds: readonly string[],
    mode: AccessMode,
): void => {
    if (auth.orgId !== null && ownerOrgIds.includes(auth.orgId)) {
        return;
    }

    if (auth.role === UserRole.PLATFORM_ADMIN && mode === 'read') {
        return;
    }

    throw new AppError('NOT_FOUND', 'Resource not found', 404);
};
