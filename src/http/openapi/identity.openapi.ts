import { z } from 'zod';
import type {
    ZodOpenApiPathsObject,
    ZodOpenApiRequestBodyObject,
    ZodOpenApiResponseObject,
} from 'zod-openapi';

import {
    acceptInvitationBodySchema,
    adminOrganizationPageSchema,
    adminOrganizationsQuerySchema,
    createInvitationBodySchema,
    createOrganizationBodySchema,
    currentUserSchema,
    invitationSchema,
    loginBodySchema,
    oauthCallbackQuerySchema,
    oauthProviderParamsSchema,
    organizationParamsSchema,
    organizationSchema,
    registerBodySchema,
    registrationAcceptedSchema,
    sessionSchema,
    teamMemberParamsSchema,
    teamSchema,
    updateOrganizationStatusBodySchema,
    verifyEmailBodySchema,
} from '../../modules/identity/identity.validation.js';
import { errorEnvelopeSchema, errorResponses, successEnvelope } from './common.openapi.js';

// An empty list marks a route as public instead of leaving its security unstated.
const publicAccess: Array<Record<string, string[]>> = [];
const bearerAuth = [{ bearerAuth: [] }];
const refreshCookieAuth = [{ refreshCookie: [] }];

const setCookieHeader = z.object({
    'Set-Cookie': z.string().meta({
        description: 'Refresh token cookie, scoped to /api/v1/auth and unreadable by scripts',
        example: 'rt=<opaque>; Path=/api/v1/auth; HttpOnly; Secure; SameSite=Strict',
    }),
});

const queueSessionCookieHeader = z.object({
    'Set-Cookie': z.string().meta({
        description: 'Queue dashboard session, scoped to /admin/queues and unreadable by scripts',
        example: 'bb_session=<opaque>; Max-Age=900; Path=/admin/queues; HttpOnly; SameSite=Strict',
    }),
});

const redirectHeaders = z.object({
    Location: z.string().meta({ description: 'Next hop of the OAuth flow' }),
});

const jsonBody = (schema: z.ZodType): ZodOpenApiRequestBodyObject => {
    return {
        required: true,
        content: { 'application/json': { schema } },
    };
};

const jsonSuccess = (description: string, data: z.ZodType): ZodOpenApiResponseObject => {
    return {
        description,
        content: { 'application/json': { schema: successEnvelope(data) } },
    };
};

const refreshRejected: ZodOpenApiResponseObject = {
    description:
        'Missing, expired or revoked refresh token (`UNAUTHENTICATED`). Replaying a token that ' +
        'was already rotated revokes its whole family (`REFRESH_TOKEN_REUSED`).',
    content: { 'application/json': { schema: errorEnvelopeSchema } },
};

const authPaths: ZodOpenApiPathsObject = {
    '/api/v1/auth/register': {
        post: {
            operationId: 'register',
            tags: ['Auth'],
            security: publicAccess,
            summary: 'Register with email and password',
            description:
                'Emails a verification link. The response is identical whether or not the email ' +
                'is already registered, so this endpoint cannot be used to discover accounts.',
            requestBody: jsonBody(registerBodySchema),
            responses: {
                '202': jsonSuccess('Verification email queued', registrationAcceptedSchema),
                '400': errorResponses.validationFailed,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/auth/verify-email': {
        post: {
            operationId: 'verifyEmail',
            tags: ['Auth'],
            security: publicAccess,
            summary: 'Confirm an email address with the emailed token and registration password',
            description:
                'The link expires after 24 hours. An incorrect password leaves it usable until ' +
                'verification succeeds or the link expires.',
            requestBody: jsonBody(verifyEmailBodySchema),
            responses: {
                '204': { description: 'Email verified' },
                '400': errorResponses.validationFailed,
                '401': errorResponses.unauthenticated,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/auth/login': {
        post: {
            operationId: 'login',
            tags: ['Auth'],
            security: publicAccess,
            summary: 'Log in with email and password',
            requestBody: jsonBody(loginBodySchema),
            responses: {
                '200': { ...jsonSuccess('Signed in', sessionSchema), headers: setCookieHeader },
                '400': errorResponses.validationFailed,
                '401': errorResponses.unauthenticated,
                '403': errorResponses.forbidden,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/auth/refresh': {
        post: {
            operationId: 'refreshSession',
            tags: ['Auth'],
            summary: 'Rotate the refresh token and issue a new access token',
            security: refreshCookieAuth,
            responses: {
                '200': { ...jsonSuccess('Rotated', sessionSchema), headers: setCookieHeader },
                '401': refreshRejected,
                '403': errorResponses.forbidden,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/auth/logout': {
        post: {
            operationId: 'logout',
            tags: ['Auth'],
            summary: 'Revoke the refresh token family and clear the cookie',
            security: refreshCookieAuth,
            responses: {
                '204': { description: 'Signed out', headers: setCookieHeader },
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
};

const oauthPaths: ZodOpenApiPathsObject = {
    '/api/v1/auth/oauth/{provider}/start': {
        get: {
            operationId: 'startOAuth',
            tags: ['Auth'],
            security: publicAccess,
            summary: 'Redirect to Google or GitHub (PKCE S256 + state)',
            requestParams: { path: oauthProviderParamsSchema },
            responses: {
                '302': { description: 'Redirect to the provider', headers: redirectHeaders },
                '400': errorResponses.validationFailed,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/auth/oauth/{provider}/callback': {
        get: {
            operationId: 'completeOAuth',
            tags: ['Auth'],
            security: publicAccess,
            summary: 'Provider callback: link a verified email, set the cookie, return to the app',
            description:
                'No tokens in the URL; the app calls /auth/refresh after landing. Refusing consent ' +
                'returns to the sign-in page. 400 = missing or mismatched state; 401 = the ' +
                'provider rejected the code or the ID token failed verification; 403 = ' +
                'unverified email ' +
                '(`details.reason: EMAIL_NOT_VERIFIED`) or suspended organization; 409 = a ' +
                'different account from this provider is already linked.',
            requestParams: { path: oauthProviderParamsSchema, query: oauthCallbackQuerySchema },
            responses: {
                '302': {
                    description: 'Redirect to the app, or to its sign-in page after a refusal',
                    headers: redirectHeaders,
                },
                '400': errorResponses.validationFailed,
                '401': errorResponses.unauthenticated,
                '403': errorResponses.forbidden,
                '409': errorResponses.conflict,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
};

const accountPaths: ZodOpenApiPathsObject = {
    '/api/v1/me': {
        get: {
            operationId: 'getCurrentUser',
            tags: ['Account'],
            summary: 'The signed-in user with their organization and role',
            security: bearerAuth,
            responses: {
                '200': jsonSuccess('Current user', currentUserSchema),
                '401': errorResponses.unauthenticated,
                '403': errorResponses.forbidden,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/organizations': {
        post: {
            operationId: 'createOrganization',
            tags: ['Account'],
            summary: 'Create an operator or carrier organization during onboarding',
            description:
                'The creator becomes OPERATOR_ADMIN or CARRIER_DISPATCHER. Call /auth/refresh ' +
                'afterwards so the access token carries the new role.',
            security: bearerAuth,
            requestBody: jsonBody(createOrganizationBodySchema),
            responses: {
                '201': jsonSuccess('Organization created', currentUserSchema),
                '400': errorResponses.validationFailed,
                '401': errorResponses.unauthenticated,
                '409': errorResponses.conflict,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/invitations': {
        post: {
            operationId: 'createInvitation',
            tags: ['Team'],
            summary: 'Invite a teammate by email (valid for 7 days)',
            description: 'The role must match the organization type, otherwise 400.',
            security: bearerAuth,
            requestBody: jsonBody(createInvitationBodySchema),
            responses: {
                '201': jsonSuccess('Invitation sent', invitationSchema),
                '400': errorResponses.validationFailed,
                '401': errorResponses.unauthenticated,
                '403': errorResponses.forbidden,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/invitations/accept': {
        post: {
            operationId: 'acceptInvitation',
            tags: ['Team'],
            summary: 'Join the inviting organization',
            description:
                'The signed-in account must own the invited email address (403 otherwise, and ' +
                'the invitation stays usable). Call /auth/refresh afterwards for the new role.',
            security: bearerAuth,
            requestBody: jsonBody(acceptInvitationBodySchema),
            responses: {
                '200': jsonSuccess('Joined', currentUserSchema),
                '400': errorResponses.validationFailed,
                '401': errorResponses.unauthenticated,
                '403': errorResponses.forbidden,
                '409': errorResponses.conflict,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
};

const teamPaths: ZodOpenApiPathsObject = {
    '/api/v1/team': {
        get: {
            operationId: 'listTeam',
            tags: ['Team'],
            summary: 'Members of the caller organization',
            security: bearerAuth,
            responses: {
                '200': jsonSuccess('Team members', teamSchema),
                '401': errorResponses.unauthenticated,
                '403': errorResponses.forbidden,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/team/{userId}': {
        delete: {
            operationId: 'removeTeamMember',
            tags: ['Team'],
            summary: 'Detach a member from the organization (their history stays)',
            description:
                'The member returns to onboarding and every one of their sessions is revoked. ' +
                'Removing yourself is refused with 409, so an organization always keeps an admin.',
            security: bearerAuth,
            requestParams: { path: teamMemberParamsSchema },
            responses: {
                '204': { description: 'Member removed' },
                '400': errorResponses.validationFailed,
                '401': errorResponses.unauthenticated,
                '403': errorResponses.forbidden,
                '404': errorResponses.notFound,
                '409': errorResponses.conflict,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
};

const adminPaths: ZodOpenApiPathsObject = {
    '/api/v1/admin/organizations': {
        get: {
            operationId: 'listOrganizations',
            tags: ['Platform admin'],
            summary: 'All organizations, newest first (keyset pagination)',
            security: bearerAuth,
            requestParams: { query: adminOrganizationsQuerySchema },
            responses: {
                '200': jsonSuccess('One page of organizations', adminOrganizationPageSchema),
                '400': errorResponses.validationFailed,
                '401': errorResponses.unauthenticated,
                '403': errorResponses.forbidden,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/admin/organizations/{id}': {
        patch: {
            operationId: 'updateOrganizationStatus',
            tags: ['Platform admin'],
            summary: 'Suspend or reactivate an organization',
            description:
                'Takes effect on the next request of every member (entitlements cache). ' +
                'Suspension also revokes every member session.',
            security: bearerAuth,
            requestParams: { path: organizationParamsSchema },
            requestBody: jsonBody(updateOrganizationStatusBodySchema),
            responses: {
                '200': jsonSuccess('Updated organization', organizationSchema),
                '400': errorResponses.validationFailed,
                '401': errorResponses.unauthenticated,
                '403': errorResponses.forbidden,
                '404': errorResponses.notFound,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
    '/api/v1/admin/queue-session': {
        post: {
            operationId: 'openQueueSession',
            tags: ['Platform admin'],
            summary: 'Open a 15-minute cookie session for the queue dashboard at /admin/queues',
            description:
                'Browser navigation cannot send a Bearer header, so this trades the access token ' +
                'for an httpOnly cookie scoped to the dashboard path. Redis stores only the ' +
                'SHA-256 of the cookie, and every dashboard request re-reads the role from ' +
                'PostgreSQL.',
            security: bearerAuth,
            responses: {
                '204': { description: 'Session opened', headers: queueSessionCookieHeader },
                '401': errorResponses.unauthenticated,
                '403': errorResponses.forbidden,
                '429': errorResponses.rateLimited,
                '503': errorResponses.dependencyUnavailable,
            },
        },
    },
};

export const identityPaths: ZodOpenApiPathsObject = {
    ...authPaths,
    ...oauthPaths,
    ...accountPaths,
    ...teamPaths,
    ...adminPaths,
};
