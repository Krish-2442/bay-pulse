import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
    adminOrganizationsQuerySchema,
    createInvitationBodySchema,
    loginBodySchema,
    oauthCallbackQuerySchema,
    registerBodySchema,
    verifyEmailBodySchema,
} from '../../src/modules/identity/identity.validation.js';

const accepts = (schema: z.ZodType, value: unknown): boolean => {
    return schema.safeParse(value).success;
};

const validRegistration = {
    email: 'Dispatch@DeccanFreight.test',
    password: 'correct-horse-battery',
    displayName: '  Ravi Patil  ',
};

describe('registerBodySchema', () => {
    it('lower-cases the email and trims the display name', () => {
        const parsed = registerBodySchema.parse(validRegistration);

        expect(parsed.email).toBe('dispatch@deccanfreight.test');
        expect(parsed.displayName).toBe('Ravi Patil');
    });

    it('rejects extra fields, so a client cannot assign itself a role', () => {
        const withRole = { ...validRegistration, role: 'PLATFORM_ADMIN' };
        const result = registerBodySchema.safeParse(withRole);

        expect(result.success).toBe(false);
        expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
    });

    it('enforces the password length policy at registration but not at login', () => {
        const shortPassword = 'x'.repeat(11);
        const hugePassword = 'x'.repeat(129);
        const email = 'dispatch@deccanfreight.test';
        const weakRegistration = { ...validRegistration, password: shortPassword };

        expect(accepts(registerBodySchema, weakRegistration)).toBe(false);
        expect(accepts(loginBodySchema, { email, password: shortPassword })).toBe(true);
        expect(accepts(loginBodySchema, { email, password: hugePassword })).toBe(false);
    });
});

describe('single-use tokens', () => {
    it('accepts exactly 43 base64url characters', () => {
        const token = 'A'.repeat(42) + '_';

        const { password } = validRegistration;
        expect(accepts(verifyEmailBodySchema, { token, password })).toBe(true);
        expect(accepts(verifyEmailBodySchema, { token: token + 'A', password })).toBe(false);
        expect(accepts(verifyEmailBodySchema, { token: 'A'.repeat(42) + '+', password })).toBe(
            false,
        );
    });

    it('requires a password but lets a short typo reach the password check', () => {
        const token = 'A'.repeat(43);

        expect(accepts(verifyEmailBodySchema, { token })).toBe(false);
        expect(accepts(verifyEmailBodySchema, { token, password: '' })).toBe(false);
        expect(accepts(verifyEmailBodySchema, { token, password: 'x' })).toBe(true);
        expect(accepts(verifyEmailBodySchema, { token, password: 'x'.repeat(129) })).toBe(false);
    });
});

describe('createInvitationBodySchema', () => {
    it('never lets an invitation grant PLATFORM_ADMIN', () => {
        const invitation = { email: 'gate2@sahyadriagro.test', role: 'GATE_CLERK' };
        const adminInvitation = { ...invitation, role: 'PLATFORM_ADMIN' };

        expect(accepts(createInvitationBodySchema, invitation)).toBe(true);
        expect(accepts(createInvitationBodySchema, adminInvitation)).toBe(false);
    });
});

describe('oauthCallbackQuerySchema', () => {
    it('tolerates provider-added parameters but still requires state', () => {
        const googleCallback = { state: 's1', code: 'c1', scope: 'openid email', authuser: '0' };

        const parsed = oauthCallbackQuerySchema.parse(googleCallback);

        expect(parsed).toEqual({ state: 's1', code: 'c1' });
        expect(accepts(oauthCallbackQuerySchema, { code: 'c1' })).toBe(false);
    });
});

describe('adminOrganizationsQuerySchema', () => {
    it('coerces the string limit from the query string and applies the default', () => {
        const parsed = adminOrganizationsQuerySchema.parse({ limit: '10', status: 'SUSPENDED' });

        expect(parsed).toEqual({ limit: 10, status: 'SUSPENDED' });
        expect(adminOrganizationsQuerySchema.parse({})).toEqual({ limit: 25 });
    });

    it('rejects out-of-range limits and unknown filters', () => {
        expect(accepts(adminOrganizationsQuerySchema, { limit: '101' })).toBe(false);
        expect(accepts(adminOrganizationsQuerySchema, { plan: 'PRO' })).toBe(false);
    });
});
