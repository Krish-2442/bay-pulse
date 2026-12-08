import type { ZodOpenApiPathsObject } from 'zod-openapi';

import {
    balanceListSchema,
    ledgerPageSchema,
    ledgerQuerySchema,
} from '../../modules/ledger/ledger.validation.js';
import {
    bearerAuth,
    errorResponses,
    jsonResponse,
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
};
