import { Router } from 'express';

import { UserRole } from '../../generated/prisma/enums.js';
import { pageQuerySchema } from '../../http/openapi/common.openapi.js';
import { validate } from '../../http/validate.js';
import { idempotency } from '../../infra/redis/idempotency.middleware.js';
import { rateLimitCaller, rateLimitFacility } from '../billing/entitlements.middleware.js';
import { resolveFacilityOperator } from '../facilities/facilities.service.js';
import { facilityParamsSchema } from '../facilities/facilities.validation.js';
import { getCallerOrgId, requireAuth, requireRole } from '../identity/auth.middleware.js';
import * as appointmentsController from './appointments.controller.js';
import { resolveAppointmentOperator } from './appointments.service.js';
import {
    appointmentParamsSchema,
    cancelBodySchema,
    carrierSearchQuerySchema,
    createAppointmentBodySchema,
    createWalkInBodySchema,
    listAppointmentsQuerySchema,
    moveBodySchema,
    rescheduleBodySchema,
    updatePalletsBodySchema,
    waiveFeeBodySchema,
} from './appointments.validation.js';

/**
 * Mounted under /api/v1. Each route runs requireAuth → rate limit → role check → validate →
 * controller, with idempotency between the role check and validate on book, walk-in and
 * reschedule only. Book and reschedule spend the per-(carrier, operator) budget; every other
 * route uses the caller's budget. Yard steps (check-in, at-door, complete, move, pallets) are
 * operator staff only, and waive-fee is operator admin only.
 */
export const createAppointmentsRouter = (): Router => {
    const router = Router();
    const dispatcher = requireRole(UserRole.CARRIER_DISPATCHER);
    const yardStaff = requireRole(UserRole.OPERATOR_ADMIN, UserRole.GATE_CLERK);
    const canCancel = requireRole(UserRole.CARRIER_DISPATCHER, UserRole.OPERATOR_ADMIN);
    const operatorAdmin = requireRole(UserRole.OPERATOR_ADMIN);
    const gatePassReaders = requireRole(
        UserRole.CARRIER_DISPATCHER,
        UserRole.OPERATOR_ADMIN,
        UserRole.GATE_CLERK,
    );
    const viewers = requireRole(
        UserRole.CARRIER_DISPATCHER,
        UserRole.OPERATOR_ADMIN,
        UserRole.GATE_CLERK,
        UserRole.PLATFORM_ADMIN,
    );

    // Keys live under the caller's organization, so two tenants can never collide on one key.
    const idempotentPerOrg = idempotency(getCallerOrgId);

    router.post(
        '/facilities/:fid/appointments',
        requireAuth,
        rateLimitFacility(resolveFacilityOperator),
        dispatcher,
        idempotentPerOrg,
        validate({ params: facilityParamsSchema, body: createAppointmentBodySchema }),
        appointmentsController.bookAppointment,
    );
    router.post(
        '/facilities/:fid/walk-ins',
        requireAuth,
        rateLimitCaller,
        yardStaff,
        idempotentPerOrg,
        validate({ params: facilityParamsSchema, body: createWalkInBodySchema }),
        appointmentsController.createWalkIn,
    );
    router.get(
        '/carriers',
        requireAuth,
        rateLimitCaller,
        yardStaff,
        validate({ query: carrierSearchQuerySchema }),
        appointmentsController.searchCarriers,
    );

    router.get(
        '/appointments',
        requireAuth,
        rateLimitCaller,
        viewers,
        validate({ query: listAppointmentsQuerySchema }),
        appointmentsController.listAppointments,
    );
    router.get(
        '/appointments/:id',
        requireAuth,
        rateLimitCaller,
        viewers,
        validate({ params: appointmentParamsSchema }),
        appointmentsController.getAppointment,
    );
    router.get(
        '/appointments/:id/events',
        requireAuth,
        rateLimitCaller,
        viewers,
        validate({ params: appointmentParamsSchema, query: pageQuerySchema }),
        appointmentsController.listAppointmentEvents,
    );
    router.get(
        '/appointments/:id/gate-pass',
        requireAuth,
        rateLimitCaller,
        gatePassReaders,
        validate({ params: appointmentParamsSchema }),
        appointmentsController.getGatePass,
    );
    router.post(
        '/appointments/:id/reschedule',
        requireAuth,
        rateLimitFacility(resolveAppointmentOperator),
        dispatcher,
        idempotentPerOrg,
        validate({ params: appointmentParamsSchema, body: rescheduleBodySchema }),
        appointmentsController.rescheduleAppointment,
    );
    router.post(
        '/appointments/:id/cancel',
        requireAuth,
        rateLimitCaller,
        canCancel,
        validate({ params: appointmentParamsSchema, body: cancelBodySchema }),
        appointmentsController.cancelAppointment,
    );

    // Yard steps need no Idempotency-Key: each is a guarded transition, so a retry gets 409.
    router.post(
        '/appointments/:id/check-in',
        requireAuth,
        rateLimitCaller,
        yardStaff,
        validate({ params: appointmentParamsSchema }),
        appointmentsController.checkIn,
    );
    router.post(
        '/appointments/:id/at-door',
        requireAuth,
        rateLimitCaller,
        yardStaff,
        validate({ params: appointmentParamsSchema }),
        appointmentsController.markAtDoor,
    );
    router.post(
        '/appointments/:id/complete',
        requireAuth,
        rateLimitCaller,
        yardStaff,
        validate({ params: appointmentParamsSchema }),
        appointmentsController.completeAppointment,
    );
    router.post(
        '/appointments/:id/move',
        requireAuth,
        rateLimitCaller,
        yardStaff,
        validate({ params: appointmentParamsSchema, body: moveBodySchema }),
        appointmentsController.moveToDoor,
    );
    router.patch(
        '/appointments/:id/pallets',
        requireAuth,
        rateLimitCaller,
        yardStaff,
        validate({ params: appointmentParamsSchema, body: updatePalletsBodySchema }),
        appointmentsController.updatePallets,
    );
    router.post(
        '/appointments/:id/waive-fee',
        requireAuth,
        rateLimitCaller,
        operatorAdmin,
        validate({ params: appointmentParamsSchema, body: waiveFeeBodySchema }),
        appointmentsController.waiveFee,
    );

    return router;
};
