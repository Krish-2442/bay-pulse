import { Router, type Request } from 'express';

import { UserRole } from '../../generated/prisma/enums.js';
import { idSchema } from '../../http/openapi/common.openapi.js';
import { validate } from '../../http/validate.js';
import { AppError } from '../../shared/app-error.js';
import {
    rateLimitCaller,
    rateLimitFacility,
    type OperatorOrgResolver,
} from '../billing/entitlements.middleware.js';
import { requireAuth, requireRole } from '../identity/auth.middleware.js';
import * as facilitiesController from './facilities.controller.js';
import { findOperatorOrgId } from './facilities.service.js';
import {
    availabilityQuerySchema,
    createDoorBodySchema,
    createFacilityBodySchema,
    doorParamsSchema,
    facilityLookupQuerySchema,
    facilityParamsSchema,
    updateDoorBodySchema,
    updateFacilityBodySchema,
} from './facilities.validation.js';

// The limiter runs before validate(), so the raw path segment is parsed here. A malformed or
// unknown id answers 404 before any counter is spent.
const operatorOfFacility: OperatorOrgResolver = async (req: Request) => {
    const parsed = idSchema.safeParse(req.params.fid);

    if (!parsed.success) {
        throw new AppError('NOT_FOUND', 'Resource not found', 404);
    }

    const operatorOrgId = await findOperatorOrgId(parsed.data);

    if (operatorOrgId === null) {
        throw new AppError('NOT_FOUND', 'Resource not found', 404);
    }

    return operatorOrgId;
};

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
        validate({ params: facilityParamsSchema, body: createDoorBodySchema }),
        facilitiesController.createDoor,
    );
    router.patch(
        '/facilities/:fid/doors/:doorId',
        requireAuth,
        rateLimitCaller,
        operatorAdmin,
        validate({ params: doorParamsSchema, body: updateDoorBodySchema }),
        facilitiesController.updateDoor,
    );

    router.get(
        '/facilities/:fid/availability',
        requireAuth,
        rateLimitFacility(operatorOfFacility),
        scheduleViewer,
        validate({ params: facilityParamsSchema, query: availabilityQuerySchema }),
        facilitiesController.getAvailability,
    );

    return router;
};
