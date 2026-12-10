import type { ZodOpenApiPathsObject, ZodOpenApiResponseObject } from 'zod-openapi';

import { facilityParamsSchema } from '../../modules/facilities/facilities.validation.js';
import {
    streamEventSchema,
    streamQuerySchema,
    streamTicketBodySchema,
    streamTicketSchema,
} from '../../modules/stream/stream.validation.js';
import {
    bearerAuth,
    errorResponses,
    jsonRequestBody,
    jsonResponse,
    routeError,
    signedInErrorResponses,
} from './common.openapi.js';

const eventStream = (description: string): ZodOpenApiResponseObject => {
    return {
        description:
            `${description}. Starts with a \`ready\` event, sends \`: keep-alive\` every 25 s, ` +
            'and ends with `retry: 3000` when the server shuts down.',
        content: { 'text/event-stream': { schema: streamEventSchema } },
    };
};

// Shared by the three stream routes: the ticket, not a Bearer token, authenticates them.
const streamErrors = {
    '400': errorResponses.validationFailed,
    '401': routeError('The ticket is unknown, expired or already used (`UNAUTHENTICATED`)'),
    '403': routeError('The ticket was issued for a different stream (`FORBIDDEN`)'),
    '503': routeError(
        'Redis is unreachable or the server is shutting down; get a new ticket and retry ' +
            '(`DEPENDENCY_UNAVAILABLE`)',
    ),
};

export const streamPaths: ZodOpenApiPathsObject = {
    '/api/v1/stream/ticket': {
        post: {
            operationId: 'createStreamTicket',
            tags: ['Live updates'],
            summary: 'Trade the Bearer token for a single-use, 30-second stream ticket',
            description:
                'yard: OPERATOR_ADMIN and GATE_CLERK of the facility, PLATFORM_ADMIN. ' +
                'availability: the same plus CARRIER_DISPATCHER. org: any organization member. ' +
                'Request a new ticket for every connection; a ticket opens exactly one stream.',
            security: bearerAuth,
            requestBody: jsonRequestBody(streamTicketBodySchema),
            responses: {
                '201': jsonResponse('Ticket issued', streamTicketSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/stream/facilities/{fid}': {
        get: {
            operationId: 'streamYard',
            tags: ['Live updates'],
            summary: 'Live Yard Board events for one facility (server-sent events)',
            description: 'Load `GET /api/v1/facilities/{fid}/board` after the `ready` event.',
            requestParams: { path: facilityParamsSchema, query: streamQuerySchema },
            responses: {
                '200': eventStream('Appointment and detention events'),
                ...streamErrors,
            },
        },
    },
    '/api/v1/stream/availability/{fid}': {
        get: {
            operationId: 'streamAvailability',
            tags: ['Live updates'],
            summary: 'Availability changes for one facility (server-sent events)',
            description: 'Reload the named grid on each `availability.changed` event.',
            requestParams: { path: facilityParamsSchema, query: streamQuerySchema },
            responses: {
                '200': eventStream('Grid change notices'),
                ...streamErrors,
            },
        },
    },
    '/api/v1/stream/org': {
        get: {
            operationId: 'streamOrganization',
            tags: ['Live updates'],
            summary: "Events for the ticket holder's own organization (server-sent events)",
            description: 'Carriers receive every change to their own appointments here.',
            requestParams: { query: streamQuerySchema },
            responses: {
                '200': eventStream('Organization events'),
                ...streamErrors,
            },
        },
    },
};
