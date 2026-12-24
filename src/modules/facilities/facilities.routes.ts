import { Router } from 'express';

import { UserRole } from '../../generated/prisma/enums.js';
import { validate } from '../../http/validate.js';
import { rateLimitCaller, rateLimitFacility } from '../billing/entitlements.middleware.js';
import { requireAuth, requireRole } from '../identity/auth.middleware.js';
import { blockDemoAccounts } from '../identity/demo.middleware.js';
import * as facilitiesController from './facilities.controller.js';
import { resolveFacilityOperator } from './facilities.service.js';
import {
    availabilityQuerySchema,
    boardQuerySchema,
    createDoorBodySchema,
    createFacilityBodySchema,
    doorParamsSchema,
    facilityLookupQuerySchema,
    facilityParamsSchema,
    updateDoorBodySchema,
    updateFacilityBodySchema,
} from './facilities.validation.js';

/**
 * Mounted under /api/v1. Operator staff manage their own facilities and doors; carriers look a
 * facility up by booking code and read its availability on a per-(carrier, operator) budget.
 */
export const createFacilitiesRouter = (): Router => {
    const router = Router();
    const operatorAdmin = requireRole(UserRole.OPERATOR_ADMIN);
    const dispatcher = requireRole(UserRole.CARRIER_DISPATCHER);
    const facilityStaff = requireRole(
        UserRole.OPERATOR_ADMIN,
        UserRole.GATE_CLERK,
        UserRole.PLATFORM_ADMIN,
    );
    const scheduleViewer = requireRole(
        UserRole.CARRIER_DISPATCHER,
        UserRole.OPERATOR_ADMIN,
        UserRole.GATE_CLERK,
        UserRole.PLATFORM_ADMIN,
    );

    router.get(
        '/facilities',
        requireAuth,
        rateLimitCaller,
        facilityStaff,
        facilitiesController.listFacilities,
    );
    router.post(
        '/facilities',
        requireAuth,
        rateLimitCaller,
        operatorAdmin,
        blockDemoAccounts,
        validate({ body: createFacilityBodySchema }),
        facilitiesController.createFacility,
    );

    // Registered before /facilities/:fid so "lookup" is never read as a facility id.
    router.get(
        '/facilities/lookup',
        requireAuth,
        rateLimitCaller,
        dispatcher,
        validate({ query: facilityLookupQuerySchema }),
        facilitiesController.lookupFacility,
    );
    router.patch(
        '/facilities/:fid',
        requireAuth,
        rateLimitCaller,
        operatorAdmin,
        blockDemoAccounts,
        validate({ params: facilityParamsSchema, body: updateFacilityBodySchema }),
        facilitiesController.updateFacility,
    );

    router.get(
        '/facilities/:fid/doors',
        requireAuth,
        rateLimitCaller,
        facilityStaff,
        validate({ params: facilityParamsSchema }),
        facilitiesController.listDoors,
    );
    router.post(
        '/facilities/:fid/doors',
        requireAuth,
        rateLimitCaller,
        operatorAdmin,
        blockDemoAccounts,
        validate({ params: facilityParamsSchema, body: createDoorBodySchema }),
        facilitiesController.createDoor,
    );
    router.patch(
        '/facilities/:fid/doors/:doorId',
        requireAuth,
        rateLimitCaller,
        operatorAdmin,
        blockDemoAccounts,
        validate({ params: doorParamsSchema, body: updateDoorBodySchema }),
        facilitiesController.updateDoor,
    );

    router.get(
        '/facilities/:fid/availability',
        requireAuth,
        rateLimitFacility(resolveFacilityOperator),
        scheduleViewer,
        validate({ params: facilityParamsSchema, query: availabilityQuerySchema }),
        facilitiesController.getAvailability,
    );
    router.get(
        '/facilities/:fid/board',
        requireAuth,
        rateLimitCaller,
        facilityStaff,
        validate({ params: facilityParamsSchema, query: boardQuerySchema }),
        facilitiesController.getYardBoard,
    );

    return router;
};
