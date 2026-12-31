import { z } from 'zod';

import { OrgStatus, OrgType, UserRole } from '../../generated/prisma/enums.js';
import {
    idSchema,
    pageOf,
    pageQuerySchema,
    timestampSchema,
} from '../../http/openapi/common.openapi.js';

// Matches the users_email_lowercase_check constraint, so lookups never depend on letter case.
const emailSchema = z
    .email()
    .max(254)
    .toLowerCase()
    .meta({ example: 'dispatch@deccanfreight.test' });

const displayNameSchema = z.string().trim().min(1).max(80).meta({ example: 'Ananya Kulkarni' });

const organizationNameSchema = z
    .string()
    .trim()
    .min(2)
    .max(120)
    .meta({ example: 'Sahyadri Agro Foods' });

// A 256-bit random token in base64url: 43 characters, no padding.
const opaqueTokenSchema = z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/, 'Malformed token')
    .meta({ description: 'Single-use token from the emailed link' });

const invitableRoleSchema = z.enum([
    UserRole.OPERATOR_ADMIN,
    UserRole.GATE_CLERK,
    UserRole.CARRIER_DISPATCHER,
]);

export const registerBodySchema = z
    .strictObject({
        email: emailSchema,
        // The upper bound keeps oversized passwords away from the hasher (long-password DoS).
        password: z.string().min(12).max(128),
        displayName: displayNameSchema,
    })
    .meta({ id: 'RegisterRequest' });

export const verifyEmailBodySchema = z
    .strictObject({
        token: opaqueTokenSchema,
        password: z.string().min(1).max(128),
    })
    .meta({ id: 'VerifyEmailRequest' });

export const loginBodySchema = z
    .strictObject({
        email: emailSchema,
        // Login never re-applies the registration policy, so older passwords keep working.
        password: z.string().min(1).max(128),
    })
    .meta({ id: 'LoginRequest' });

export const oauthProviderParamsSchema = z.strictObject({
    provider: z.enum(['google', 'github']),
});

// Not strict: providers append their own parameters (Google adds scope, authuser, prompt, iss).
export const oauthCallbackQuerySchema = z.object({
    state: z.string().min(1).max(512),
    code: z.string().min(1).max(2048).optional(),
    error: z.string().max(256).optional(),
});

export const createOrganizationBodySchema = z
    .strictObject({
        type: z.enum(OrgType),
        name: organizationNameSchema,
    })
    .meta({ id: 'CreateOrganizationRequest' });

export const createInvitationBodySchema = z
    .strictObject({
        email: emailSchema,
        role: invitableRoleSchema,
    })
    .meta({ id: 'CreateInvitationRequest' });

export const acceptInvitationBodySchema = z
    .strictObject({
        token: opaqueTokenSchema,
    })
    .meta({ id: 'AcceptInvitationRequest' });

export const teamMemberParamsSchema = z.strictObject({
    userId: idSchema,
});

export const adminOrganizationsQuerySchema = pageQuerySchema.extend({
    type: z.enum(OrgType).optional(),
    status: z.enum(OrgStatus).optional(),
    q: z.string().trim().min(2).max(120).optional().meta({ description: 'Name contains' }),
});

export const organizationParamsSchema = z.strictObject({
    id: idSchema,
});

export const updateOrganizationStatusBodySchema = z
    .strictObject({
        status: z.enum(OrgStatus),
    })
    .meta({ id: 'UpdateOrganizationStatusRequest' });

export const organizationSchema = z
    .strictObject({
        id: idSchema,
        name: z.string(),
        type: z.enum(OrgType),
        status: z.enum(OrgStatus),
    })
    .meta({ id: 'Organization' });

export const currentUserSchema = z
    .strictObject({
        id: idSchema,
        email: z.string(),
        displayName: z.string(),
        role: z.enum(UserRole).nullable().meta({ description: 'Null while onboarding' }),
        emailVerified: z.boolean(),
        organization: organizationSchema.nullable(),
    })
    .meta({ id: 'CurrentUser' });

export const sessionSchema = z
    .strictObject({
        accessToken: z.string().meta({ description: 'HS256 JWT; keep it in memory only' }),
        tokenType: z.literal('Bearer'),
        expiresIn: z.number().int().meta({ description: 'Seconds', example: 900 }),
        user: currentUserSchema,
    })
    .meta({ id: 'Session' });

export const registrationAcceptedSchema = z
    .strictObject({
        email: z.string().meta({ description: 'Where the verification link was sent' }),
    })
    .meta({ id: 'RegistrationAccepted' });

export const invitationSchema = z
    .strictObject({
        email: z.string(),
        role: invitableRoleSchema,
        expiresAt: timestampSchema,
    })
    .meta({ id: 'Invitation' });

export const teamMemberSchema = z
    .strictObject({
        id: idSchema,
        email: z.string(),
        displayName: z.string(),
        role: z.enum(UserRole),
        emailVerified: z.boolean(),
        createdAt: timestampSchema,
    })
    .meta({ id: 'TeamMember' });

export const teamSchema = z
    .strictObject({
        members: z.array(teamMemberSchema),
    })
    .meta({ id: 'Team' });

export const adminOrganizationSchema = organizationSchema
    .extend({
        createdAt: timestampSchema,
    })
    .meta({ id: 'AdminOrganization' });

export const adminOrganizationPageSchema = pageOf(adminOrganizationSchema).meta({
    id: 'AdminOrganizationPage',
});

export type RegisterBody = z.infer<typeof registerBodySchema>;
export type VerifyEmailBody = z.infer<typeof verifyEmailBodySchema>;
export type LoginBody = z.infer<typeof loginBodySchema>;
export type OAuthProviderParams = z.infer<typeof oauthProviderParamsSchema>;
export type OAuthCallbackQuery = z.infer<typeof oauthCallbackQuerySchema>;
export type CreateOrganizationBody = z.infer<typeof createOrganizationBodySchema>;
export type CreateInvitationBody = z.infer<typeof createInvitationBodySchema>;
export type AcceptInvitationBody = z.infer<typeof acceptInvitationBodySchema>;
export type TeamMemberParams = z.infer<typeof teamMemberParamsSchema>;
export type AdminOrganizationsQuery = z.infer<typeof adminOrganizationsQuerySchema>;
export type OrganizationParams = z.infer<typeof organizationParamsSchema>;
export type UpdateOrganizationStatusBody = z.infer<typeof updateOrganizationStatusBodySchema>;
export type Organization = z.infer<typeof organizationSchema>;
export type CurrentUser = z.infer<typeof currentUserSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type Invitation = z.infer<typeof invitationSchema>;
export type TeamMember = z.infer<typeof teamMemberSchema>;
export type Team = z.infer<typeof teamSchema>;
export type AdminOrganization = z.infer<typeof adminOrganizationSchema>;
export type AdminOrganizationPage = z.infer<typeof adminOrganizationPageSchema>;
