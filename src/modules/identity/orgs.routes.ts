import { Router } from 'express';

import { UserRole } from '../../generated/prisma/enums.js';
import { validate } from '../../http/validate.js';
import { rateLimitCaller } from '../billing/entitlements.middleware.js';
import { requireAuth, requireRole } from './auth.middleware.js';
import { blockDemoAccounts } from './demo.middleware.js';
import {
    acceptInvitationBodySchema,
    adminOrganizationsQuerySchema,
    createInvitationBodySchema,
    createOrganizationBodySchema,
    organizationParamsSchema,
    teamMemberParamsSchema,
    updateOrganizationStatusBodySchema,
} from './identity.validation.js';
import * as orgsController from './orgs.controller.js';

/**
 * Mounted under /api/v1. Creating an organization and accepting an invitation need no role, so a
 * user who is still onboarding can reach them; everything else is role-gated. Organization
 * members spend their organization's budget; org-less callers spend a per-user one.
 */
export const createOrgsRouter = (): Router => {
    const router = Router();
    const teamAdmin = requireRole(UserRole.OPERATOR_ADMIN, UserRole.CARRIER_DISPATCHER);
    const platformAdmin = requireRole(UserRole.PLATFORM_ADMIN);

    router.post(
        '/organizations',
        requireAuth,
        rateLimitCaller,
        validate({ body: createOrganizationBodySchema }),
        orgsController.createOrganization,
    );
    router.post(
        '/invitations',
        requireAuth,
        rateLimitCaller,
        teamAdmin,
        blockDemoAccounts,
        validate({ body: createInvitationBodySchema }),
        orgsController.createInvitation,
    );
    router.post(
        '/invitations/accept',
        requireAuth,
        rateLimitCaller,
        validate({ body: acceptInvitationBodySchema }),
        orgsController.acceptInvitation,
    );

    router.get('/team', requireAuth, rateLimitCaller, teamAdmin, orgsController.listTeam);
    router.delete(
        '/team/:userId',
        requireAuth,
        rateLimitCaller,
        teamAdmin,
        blockDemoAccounts,
        validate({ params: teamMemberParamsSchema }),
        orgsController.removeTeamMember,
    );

    router.get(
        '/admin/organizations',
        requireAuth,
        rateLimitCaller,
        platformAdmin,
        validate({ query: adminOrganizationsQuerySchema }),
        orgsController.listOrganizations,
    );
    router.patch(
        '/admin/organizations/:id',
        requireAuth,
        rateLimitCaller,
        platformAdmin,
        blockDemoAccounts,
        validate({ params: organizationParamsSchema, body: updateOrganizationStatusBodySchema }),
        orgsController.updateOrganizationStatus,
    );

    // Trades the Bearer token for the httpOnly cookie that opens /admin/queues in a browser.
    router.post(
        '/admin/queue-session',
        requireAuth,
        rateLimitCaller,
        platformAdmin,
        orgsController.openQueueSession,
    );

    return router;
};
