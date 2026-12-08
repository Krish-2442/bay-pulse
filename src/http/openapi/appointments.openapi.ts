import type { ZodOpenApiPathsObject } from 'zod-openapi';

import {
    appointmentEventPageSchema,
    appointmentPageSchema,
    appointmentParamsSchema,
    appointmentSchema,
    cancelBodySchema,
    carrierListSchema,
    carrierSearchQuerySchema,
    createAppointmentBodySchema,
    createWalkInBodySchema,
    departureSchema,
    gatePassPendingSchema,
    gatePassReadySchema,
    listAppointmentsQuerySchema,
    moveBodySchema,
    rescheduleBodySchema,
    updatePalletsBodySchema,
    waiveFeeBodySchema,
} from '../../modules/appointments/appointments.validation.js';
import { facilityParamsSchema } from '../../modules/facilities/facilities.validation.js';
import {
    bearerAuth,
    errorResponses,
    idempotencyKeyHeaderSchema,
    idempotentConflict,
    idempotentJsonResponse,
    idempotentUnprocessable,
    jsonRequestBody,
    jsonResponse,
    pageQuerySchema,
    routeError,
    signedInErrorResponses,
} from './common.openapi.js';

const bookingRuleViolations =
    'A booking rule failed: `OUTSIDE_BOOKING_HORIZON`, `OUTSIDE_OPERATING_HOURS` or ' +
    '`BOOKING_NOTICE_TOO_SHORT`';

const invalidState = routeError(
    'The appointment is not in a status that allows this action (`INVALID_STATE`, with the ' +
        'current status in `details`)',
);

const bookingPaths: ZodOpenApiPathsObject = {
    '/api/v1/facilities/{fid}/appointments': {
        post: {
            operationId: 'bookAppointment',
            tags: ['Appointments'],
            summary: 'Book a dock appointment (the first free door of the type is assigned)',
            description:
                'Roles: CARRIER_DISPATCHER. Atomic: the facility and the chosen door are locked ' +
                'in one transaction, so two carriers can never get the same door and slot.',
            security: bearerAuth,
            requestParams: { path: facilityParamsSchema, header: idempotencyKeyHeaderSchema },
            requestBody: jsonRequestBody(createAppointmentBodySchema),
            responses: {
                '201': idempotentJsonResponse('Appointment confirmed', appointmentSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': idempotentConflict(
                    'No door is free for that slot (`SLOT_UNAVAILABLE`) or the facility is full ' +
                        'for the day (`DAILY_CAP_REACHED`)',
                ),
                '422': idempotentUnprocessable(bookingRuleViolations),
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/facilities/{fid}/walk-ins': {
        post: {
            operationId: 'createWalkIn',
            tags: ['Appointments'],
            summary: 'Book and check in a truck that arrived without an appointment',
            description:
                'Roles: OPERATOR_ADMIN, GATE_CLERK. Starts at the current slot boundary in ' +
                'facility time and must end before closing.',
            security: bearerAuth,
            requestParams: { path: facilityParamsSchema, header: idempotencyKeyHeaderSchema },
            requestBody: jsonRequestBody(createWalkInBodySchema),
            responses: {
                '201': idempotentJsonResponse('Walk-in checked in', appointmentSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': idempotentConflict(
                    'No door is free now (`SLOT_UNAVAILABLE`) or the facility is full for the ' +
                        'day (`DAILY_CAP_REACHED`)',
                ),
                '422': idempotentUnprocessable(
                    'The walk-in would run past closing time (`OUTSIDE_OPERATING_HOURS`)',
                ),
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/carriers': {
        get: {
            operationId: 'searchCarriers',
            tags: ['Appointments'],
            summary: 'Find a carrier organization by name for a walk-in',
            description: 'Roles: OPERATOR_ADMIN, GATE_CLERK. At most 20 matches.',
            security: bearerAuth,
            requestParams: { query: carrierSearchQuerySchema },
            responses: {
                '200': jsonResponse('Matching carriers', carrierListSchema),
                '400': errorResponses.validationFailed,
                ...signedInErrorResponses,
            },
        },
    },
};

const appointmentPaths: ZodOpenApiPathsObject = {
    '/api/v1/appointments': {
        get: {
            operationId: 'listAppointments',
            tags: ['Appointments'],
            summary: 'Appointments visible to the caller, newest first (keyset pagination)',
            description:
                'Roles: CARRIER_DISPATCHER (own bookings), OPERATOR_ADMIN, GATE_CLERK, ' +
                'PLATFORM_ADMIN. `from` and `to` are facility-local dates, inclusive.',
            security: bearerAuth,
            requestParams: { query: listAppointmentsQuerySchema },
            responses: {
                '200': jsonResponse('One page of appointments', appointmentPageSchema),
                '400': errorResponses.validationFailed,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/appointments/{id}': {
        get: {
            operationId: 'getAppointment',
            tags: ['Appointments'],
            summary: 'One appointment',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema },
            responses: {
                '200': jsonResponse('Appointment', appointmentSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/appointments/{id}/events': {
        get: {
            operationId: 'listAppointmentEvents',
            tags: ['Appointments'],
            summary: 'Audit trail of an appointment, oldest first',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema, query: pageQuerySchema },
            responses: {
                '200': jsonResponse('One page of events', appointmentEventPageSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/appointments/{id}/reschedule': {
        post: {
            operationId: 'rescheduleAppointment',
            tags: ['Appointments'],
            summary: 'Move a confirmed appointment to another slot',
            description:
                'Roles: CARRIER_DISPATCHER. Allowed only before the late-cancel window opens.',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema, header: idempotencyKeyHeaderSchema },
            requestBody: jsonRequestBody(rescheduleBodySchema),
            responses: {
                '200': idempotentJsonResponse('Rescheduled', appointmentSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': idempotentConflict(
                    'No door is free for the new slot (`SLOT_UNAVAILABLE`), the new day is full ' +
                        '(`DAILY_CAP_REACHED`) or the appointment is no longer confirmed ' +
                        '(`INVALID_STATE`)',
                ),
                '422': idempotentUnprocessable(
                    `${bookingRuleViolations}, or \`INSIDE_LATE_CANCEL_WINDOW\``,
                ),
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/appointments/{id}/cancel': {
        post: {
            operationId: 'cancelAppointment',
            tags: ['Appointments'],
            summary: 'Cancel an appointment',
            description:
                'Roles: CARRIER_DISPATCHER, OPERATOR_ADMIN. A carrier cancelling inside the ' +
                'late-cancel window is charged the late-cancel fee; operators never are.',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema },
            requestBody: jsonRequestBody(cancelBodySchema),
            responses: {
                '200': jsonResponse('Cancelled', appointmentSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': invalidState,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/appointments/{id}/gate-pass': {
        get: {
            operationId: 'getGatePass',
            tags: ['Appointments'],
            summary: 'Download link for the gate pass PDF',
            description:
                'Roles: CARRIER_DISPATCHER (own), OPERATOR_ADMIN, GATE_CLERK. 202 means the PDF ' +
                'is still being generated; retry after a few seconds.',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema },
            responses: {
                '200': jsonResponse('Presigned link', gatePassReadySchema),
                '202': jsonResponse('Still generating', gatePassPendingSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': invalidState,
                ...signedInErrorResponses,
            },
        },
    },
};

const yardPaths: ZodOpenApiPathsObject = {
    '/api/v1/appointments/{id}/check-in': {
        post: {
            operationId: 'checkInAppointment',
            tags: ['Yard'],
            summary: 'Truck arrived at the gate: CONFIRMED to CHECKED_IN',
            description: 'Roles: OPERATOR_ADMIN, GATE_CLERK.',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema },
            responses: {
                '200': jsonResponse('Checked in', appointmentSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': routeError(
                    'Not confirmed (`INVALID_STATE`) or the grace period after the start time ' +
                        'has ended (`GRACE_PERIOD_ENDED`)',
                ),
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/appointments/{id}/at-door': {
        post: {
            operationId: 'markAtDoor',
            tags: ['Yard'],
            summary: 'Truck docked: CHECKED_IN to AT_DOOR',
            description: 'Roles: OPERATOR_ADMIN, GATE_CLERK. One truck per door at a time.',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema },
            responses: {
                '200': jsonResponse('At door', appointmentSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': routeError(
                    'Not checked in (`INVALID_STATE`) or another truck is at the door ' +
                        '(`DOOR_OCCUPIED`)',
                ),
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/appointments/{id}/complete': {
        post: {
            operationId: 'completeAppointment',
            tags: ['Yard'],
            summary: 'Truck departed: AT_DOOR to COMPLETED, posts lumper and detention charges',
            description:
                'Roles: OPERATOR_ADMIN, GATE_CLERK. Detention bills completed 15-minute blocks ' +
                'after free time; the charges and the status change commit together.',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema },
            responses: {
                '200': jsonResponse('Departed', departureSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': invalidState,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/appointments/{id}/move': {
        post: {
            operationId: 'moveAppointment',
            tags: ['Yard'],
            summary: 'Move an appointment to another door of the same facility',
            description: 'Roles: OPERATOR_ADMIN, GATE_CLERK.',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema },
            requestBody: jsonRequestBody(moveBodySchema),
            responses: {
                '200': jsonResponse('Moved', appointmentSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': routeError(
                    'The target door is booked for that time (`SLOT_UNAVAILABLE`), has a truck ' +
                        'at it (`DOOR_OCCUPIED`), or the appointment is finished ' +
                        '(`INVALID_STATE`)',
                ),
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/appointments/{id}/pallets': {
        patch: {
            operationId: 'updatePallets',
            tags: ['Yard'],
            summary: 'Correct the pallet count before departure',
            description: 'Roles: OPERATOR_ADMIN, GATE_CLERK. Lumper charges use the final count.',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema },
            requestBody: jsonRequestBody(updatePalletsBodySchema),
            responses: {
                '200': jsonResponse('Pallets updated', appointmentSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': invalidState,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/appointments/{id}/waive-fee': {
        post: {
            operationId: 'waiveFee',
            tags: ['Yard'],
            summary: 'Waive a no-show or late-cancel fee with a reversing journal',
            description: 'Roles: OPERATOR_ADMIN. At most once per appointment.',
            security: bearerAuth,
            requestParams: { path: appointmentParamsSchema },
            requestBody: jsonRequestBody(waiveFeeBodySchema),
            responses: {
                '200': jsonResponse('Fee waived', appointmentSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '409': routeError(
                    'There is no fee to waive, or it was already waived (`INVALID_STATE`)',
                ),
                ...signedInErrorResponses,
            },
        },
    },
};

export const appointmentsPaths: ZodOpenApiPathsObject = {
    ...bookingPaths,
    ...appointmentPaths,
    ...yardPaths,
};
