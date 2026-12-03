import { Router } from 'express';

import { UserRole } from '../../generated/prisma/enums.js';
import { validate } from '../../http/validate.js';
import { requireAuth, requireRole } from './auth.middleware.js';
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
 * user who is still onboarding can reach them; everything else is role-gated.
 */
export const createOrgsRouter = (): Router => {
    const router = Router();
    const teamAdmin = requireRole(UserRole.OPERATOR_ADMIN, UserRole.CARRIER_DISPATCHER);
    const platformAdmin = requireRole(UserRole.PLATFORM_ADMIN);

    router.post(
        '/organizations',
        requireAuth,
        validate({ body: createOrganizationBodySchema }),
        orgsController.createOrganization,
    );
    router.post(
        '/invitations',
        requireAuth,
        teamAdmin,
        validate({ body: createInvitationBodySchema }),
        orgsController.createInvitation,
    );
    router.post(
        '/invitations/accept',
        requireAuth,
        validate({ body: acceptInvitationBodySchema }),
        orgsController.acceptInvitation,
    );

    router.get('/team', requireAuth, teamAdmin, orgsController.listTeam);
    router.delete(
        '/team/:userId',
        requireAuth,
        teamAdmin,
        validate({ params: teamMemberParamsSchema }),
        orgsController.removeTeamMember,
    );

    router.get(
        '/admin/organizations',
        requireAuth,
        platformAdmin,
        validate({ query: adminOrganizationsQuerySchema }),
        orgsController.listOrganizations,
    );
    router.patch(
        '/admin/organizations/:id',
        requireAuth,
        platformAdmin,
        validate({ params: organizationParamsSchema, body: updateOrganizationStatusBodySchema }),
        orgsController.updateOrganizationStatus,
    );

    return router;
};
