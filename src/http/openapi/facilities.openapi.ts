import type { ZodOpenApiPathsObject } from 'zod-openapi';

import {
    availabilityQuerySchema,
    availabilitySchema,
    boardQuerySchema,
    createDoorBodySchema,
    createFacilityBodySchema,
    doorListSchema,
    doorParamsSchema,
    doorSchema,
    facilityListSchema,
    facilityLookupQuerySchema,
    facilityLookupSchema,
    facilityParamsSchema,
    facilitySchema,
    updateDoorBodySchema,
    updateFacilityBodySchema,
    yardBoardSchema,
} from '../../modules/facilities/facilities.validation.js';
import {
    bearerAuth,
    errorResponses,
    jsonRequestBody,
    jsonResponse,
    routeError,
    signedInErrorResponses,
} from './common.openapi.js';

const duplicateDoorCode = routeError(
    'Another door of this facility already uses this code (`INVALID_STATE`)',
);

const facilityPaths: ZodOpenApiPathsObject = {
    '/api/v1/facilities': {
        get: {
            operationId: 'listFacilities',
            tags: ['Facilities'],
            summary: 'Facilities of the caller organization, oldest first',
            description: 'Roles: OPERATOR_ADMIN, GATE_CLERK, PLATFORM_ADMIN.',
            security: bearerAuth,
            responses: {
                '200': jsonResponse('Facilities', facilityListSchema),
                ...signedInErrorResponses,
            },
        },
        post: {
            operationId: 'createFacility',
            tags: ['Facilities'],
            summary: 'Create a facility with its operating hours, slot grid and fees',
            description:
                'Roles: OPERATOR_ADMIN. The server generates the booking code. On the Free plan ' +
                'only the oldest facility takes new bookings; extra facilities answer 402.',
            security: bearerAuth,
            requestBody: jsonRequestBody(createFacilityBodySchema),
            responses: {
                '201': jsonResponse('Facility created', facilitySchema),
                '400': errorResponses.validationFailed,
                '402': errorResponses.paymentRequired,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/facilities/{fid}': {
        patch: {
            operationId: 'updateFacility',
            tags: ['Facilities'],
            summary: 'Change facility settings',
            description:
                'Roles: OPERATOR_ADMIN. Send only the fields that change. Cached availability ' +
                'for the facility is dropped after the change commits.',
            security: bearerAuth,
            requestParams: { path: facilityParamsSchema },
            requestBody: jsonRequestBody(updateFacilityBodySchema),
            responses: {
                '200': jsonResponse('Updated facility', facilitySchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '422': routeError(
                    'The merged settings break a facility rule, for example a new slot length ' +
                        'that no longer divides the open hours (`VALIDATION_FAILED`, ' +
                        '`details.constraint`)',
                ),
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/facilities/lookup': {
        get: {
            operationId: 'lookupFacility',
            tags: ['Facilities'],
            summary: 'Find a facility by the booking code an operator shared',
            description: 'Roles: CARRIER_DISPATCHER. Unknown codes and suspended operators: 404.',
            security: bearerAuth,
            requestParams: { query: facilityLookupQuerySchema },
            responses: {
                '200': jsonResponse('Facility booking rules', facilityLookupSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                ...signedInErrorResponses,
            },
        },
    },
};

const doorPaths: ZodOpenApiPathsObject = {
    '/api/v1/facilities/{fid}/doors': {
        get: {
            operationId: 'listDoors',
            tags: ['Facilities'],
            summary: 'Dock doors of a facility, in creation order',
            description: 'Roles: OPERATOR_ADMIN, GATE_CLERK, PLATFORM_ADMIN.',
            security: bearerAuth,
            requestParams: { path: facilityParamsSchema },
            responses: {
                '200': jsonResponse('Doors', doorListSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                ...signedInErrorResponses,
            },
        },
        post: {
            operationId: 'createDoor',
            tags: ['Facilities'],
            summary: 'Add a dock door',
            description:
                'Roles: OPERATOR_ADMIN. The Free plan books only the first 4 active doors.',
            security: bearerAuth,
            requestParams: { path: facilityParamsSchema },
            requestBody: jsonRequestBody(createDoorBodySchema),
            responses: {
                '201': jsonResponse('Door created', doorSchema),
                '400': errorResponses.validationFailed,
                '402': errorResponses.paymentRequired,
                '404': errorResponses.notFound,
                '409': duplicateDoorCode,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/facilities/{fid}/doors/{doorId}': {
        patch: {
            operationId: 'updateDoor',
            tags: ['Facilities'],
            summary: 'Rename, activate or deactivate a door',
            description:
                'Roles: OPERATOR_ADMIN. Deactivating keeps existing appointments; the door ' +
                'only stops taking new bookings.',
            security: bearerAuth,
            requestParams: { path: doorParamsSchema },
            requestBody: jsonRequestBody(updateDoorBodySchema),
            responses: {
                '200': jsonResponse('Updated door', doorSchema),
                '400': errorResponses.validationFailed,
                '402': errorResponses.paymentRequired,
                '404': errorResponses.notFound,
                '409': duplicateDoorCode,
                ...signedInErrorResponses,
            },
        },
    },
};

const scheduleViewPaths: ZodOpenApiPathsObject = {
    '/api/v1/facilities/{fid}/availability': {
        get: {
            operationId: 'getAvailability',
            tags: ['Availability'],
            summary: 'Free doors per slot for one local date and door type',
            description:
                'Roles: CARRIER_DISPATCHER (limited per operator plan), OPERATOR_ADMIN, ' +
                'GATE_CLERK, PLATFORM_ADMIN. Served from a 60-second cache that every booking ' +
                'change clears.',
            security: bearerAuth,
            requestParams: { path: facilityParamsSchema, query: availabilityQuerySchema },
            responses: {
                '200': jsonResponse('Availability grid', availabilitySchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                '422': routeError(
                    "The date is past the operator's booking horizon (`OUTSIDE_BOOKING_HORIZON`)",
                ),
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/facilities/{fid}/board': {
        get: {
            operationId: 'getYardBoard',
            tags: ['Yard'],
            summary: 'Live Yard Board snapshot: doors, appointments, yard queue, detention',
            description:
                'Roles: OPERATOR_ADMIN, GATE_CLERK, PLATFORM_ADMIN. Load this first, then apply ' +
                'live events from the yard stream.',
            security: bearerAuth,
            requestParams: { path: facilityParamsSchema, query: boardQuerySchema },
            responses: {
                '200': jsonResponse('Board snapshot', yardBoardSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                ...signedInErrorResponses,
            },
        },
    },
};

export const facilitiesPaths: ZodOpenApiPathsObject = {
    ...facilityPaths,
    ...doorPaths,
    ...scheduleViewPaths,
};
