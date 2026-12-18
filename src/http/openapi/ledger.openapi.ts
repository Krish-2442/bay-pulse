import type { ZodOpenApiPathsObject } from 'zod-openapi';

import {
    balanceListSchema,
    ledgerPageSchema,
    ledgerQuerySchema,
    statementQuerySchema,
} from '../../modules/ledger/ledger.validation.js';
import {
    bearerAuth,
    downloadLinkSchema,
    errorResponses,
    jsonResponse,
    routeError,
    signedInErrorResponses,
} from './common.openapi.js';

export const ledgerPaths: ZodOpenApiPathsObject = {
    '/api/v1/balances': {
        get: {
            operationId: 'listBalances',
            tags: ['Ledger'],
            summary: 'Running balance per operator and carrier pair',
            description:
                'Roles: OPERATOR_ADMIN (one row per carrier), CARRIER_DISPATCHER (one row per ' +
                'operator). Always summed from ledger lines, never stored; cached for 5 minutes ' +
                'and cleared by every journal of the pair.',
            security: bearerAuth,
            responses: {
                '200': jsonResponse('Balances', balanceListSchema),
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/ledger': {
        get: {
            operationId: 'listLedgerEntries',
            tags: ['Ledger'],
            summary: 'Ledger lines, newest first (keyset pagination)',
            description:
                'Roles: OPERATOR_ADMIN, CARRIER_DISPATCHER. Lines are append-only; a waived fee ' +
                'appears as a reversing journal, never as an edit.',
            security: bearerAuth,
            requestParams: { query: ledgerQuerySchema },
            responses: {
                '200': jsonResponse('One page of ledger lines', ledgerPageSchema),
                '400': errorResponses.validationFailed,
                '404': errorResponses.notFound,
                ...signedInErrorResponses,
            },
        },
    },
    '/api/v1/statements': {
        get: {
            operationId: 'getStatement',
            tags: ['Ledger'],
            summary: 'Download link for one monthly statement PDF',
            description:
                'Roles: OPERATOR_ADMIN, CARRIER_DISPATCHER. Statements are generated on the 1st ' +
                'of each month for operators on the Pro plan. Downloading never starts a ' +
                'generation, so a month without a statement is a 404, not a 202. Past ' +
                'statements stay downloadable after a downgrade.',
            security: bearerAuth,
            requestParams: { query: statementQuerySchema },
            responses: {
                '200': jsonResponse('Presigned link', downloadLinkSchema),
                '400': errorResponses.validationFailed,
                '404': routeError(
                    'No statement was generated for that month (`STATEMENT_NOT_FOUND`), or the ' +
                        'counterparty is unknown to the caller (`NOT_FOUND`)',
                ),
                ...signedInErrorResponses,
            },
        },
    },
};
