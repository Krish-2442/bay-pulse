import express, { type Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { errorHandler } from '../../src/http/error-handler.js';
import { requestId } from '../../src/http/request-id.js';
import {
    assertTenantAccess,
    createRequireAuth,
    getAuth,
    requireRole,
    type Membership,
} from '../../src/modules/identity/auth.middleware.js';
import { signAccessToken, type AccessClaims } from '../../src/modules/identity/token.service.js';
import { AppError } from '../../src/shared/app-error.js';

// Org-less callers with a stubbed membership lookup, so no Redis or Postgres is needed.
const platformAdmin: AccessClaims = {
    userId: '019ad4c2-5e1a-7b3f-9c2d-4f8e6a1b2c3d',
    role: 'PLATFORM_ADMIN',
    orgId: null,
};

const onboardingUser: AccessClaims = {
    userId: '019ad4c2-7a3c-7d5f-9e4f-6b0a8c3d4e5f',
    role: null,
    orgId: null,
};

const OPERATOR_ORG = '019ad4c2-6f2b-7c4e-8d3e-5a9f7b2c3d4e';
const CARRIER_ORG = '019ad4c2-8b4d-7e6a-8f5a-7c1b9d4e5f6a';

const memberships = new Map<string, Membership>([
    [platformAdmin.userId, { organizationId: null, role: platformAdmin.role }],
    [onboardingUser.userId, { organizationId: null, role: null }],
]);

const requireAuth = createRequireAuth(async (userId) => memberships.get(userId) ?? null);

const buildApp = (): Express => {
    const app = express();

    app.use(requestId);
    app.get('/whoami', requireAuth, (_req, res) => {
        res.json(getAuth(res));
    });
    app.get('/platform', requireAuth, requireRole('PLATFORM_ADMIN'), (_req, res) => {
        res.sendStatus(204);
    });
    app.get('/yard', requireAuth, requireRole('OPERATOR_ADMIN', 'GATE_CLERK'), (_req, res) => {
        res.sendStatus(204);
    });
    app.use(errorHandler);

    return app;
};

const bearer = async (claims: AccessClaims): Promise<string> => {
    return `Bearer ${await signAccessToken(claims)}`;
};

const tenantError = (check: () => void): unknown => {
    try {
        check();
        return undefined;
    } catch (error) {
        return error;
    }
};

describe('requireAuth', () => {
    it('answers 401 without a usable bearer token', async () => {
        const app = buildApp();

        const missing = await request(app).get('/whoami');
        const wrongScheme = await request(app).get('/whoami').set('Authorization', 'Basic YTpi');
        const garbage = await request(app).get('/whoami').set('Authorization', 'Bearer abc.def');

        for (const response of [missing, wrongScheme, garbage]) {
            expect(response.status).toBe(401);
            expect(response.body.error.code).toBe('UNAUTHENTICATED');
        }
    });

    it('exposes the verified claims to the handler', async () => {
        const response = await request(buildApp())
            .get('/whoami')
            .set('Authorization', await bearer(platformAdmin));

        expect(response.status).toBe(200);
        expect(response.body).toEqual(platformAdmin);
    });

    it('answers 401 when the account is gone or its organization or role has changed', async () => {
        const app = buildApp();
        const stale: AccessClaims[] = [
            { ...platformAdmin, userId: '019ad4c2-9c5e-7f7b-9a6b-8d2c0e5f6a7b' },
            { ...onboardingUser, role: 'PLATFORM_ADMIN' },
            { ...onboardingUser, role: 'GATE_CLERK', orgId: OPERATOR_ORG },
        ];

        for (const claims of stale) {
            const response = await request(app)
                .get('/whoami')
                .set('Authorization', await bearer(claims));

            expect(response.status).toBe(401);
            expect(response.body.error.code).toBe('UNAUTHENTICATED');
        }
    });
});

describe('requireRole', () => {
    it('lets an allowed role through and refuses every other role with 403', async () => {
        const app = buildApp();
        const admin = await bearer(platformAdmin);

        const allowed = await request(app).get('/platform').set('Authorization', admin);
        const wrongRole = await request(app).get('/yard').set('Authorization', admin);

        expect(allowed.status).toBe(204);
        expect(wrongRole.status).toBe(403);
        expect(wrongRole.body.error.code).toBe('FORBIDDEN');
    });

    it('refuses a user who is still onboarding and has no role', async () => {
        const response = await request(buildApp())
            .get('/yard')
            .set('Authorization', await bearer(onboardingUser));

        expect(response.status).toBe(403);
    });
});

describe('assertTenantAccess', () => {
    const gateClerk: AccessClaims = {
        userId: onboardingUser.userId,
        role: 'GATE_CLERK',
        orgId: OPERATOR_ORG,
    };

    const sharedRecord = [CARRIER_ORG, OPERATOR_ORG];

    it('allows members of any organization that owns the record', () => {
        expect(() => assertTenantAccess(gateClerk, [OPERATOR_ORG], 'write')).not.toThrow();
        expect(() => assertTenantAccess(gateClerk, sharedRecord, 'read')).not.toThrow();
    });

    it('answers 404, never 403, for another tenant so ids cannot be probed', () => {
        const error = tenantError(() => assertTenantAccess(gateClerk, [CARRIER_ORG], 'read'));

        expect(error).toBeInstanceOf(AppError);
        expect(error).toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
    });

    it('lets a platform admin read any tenant but never change one', () => {
        expect(() => assertTenantAccess(platformAdmin, [CARRIER_ORG], 'read')).not.toThrow();
        expect(() => assertTenantAccess(platformAdmin, [CARRIER_ORG], 'write')).toThrow(
            'Resource not found',
        );
    });

    it('treats a user without an organization as an outsider', () => {
        expect(() => assertTenantAccess(onboardingUser, sharedRecord, 'read')).toThrow(
            'Resource not found',
        );
    });
});
