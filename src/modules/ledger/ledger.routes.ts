import { Router } from 'express';

import { UserRole } from '../../generated/prisma/enums.js';
import { validate } from '../../http/validate.js';
import { rateLimitCaller } from '../billing/entitlements.middleware.js';
import { requireAuth, requireRole } from '../identity/auth.middleware.js';
import * as ledgerController from './ledger.controller.js';
import { ledgerQuerySchema, statementQuerySchema } from './ledger.validation.js';

/**
 * Mounted under /api/v1. Read-only money views: operator admins see each carrier they serve,
 * dispatchers see each operator they owe. Gate clerks handle trucks, never money.
 */
export const createLedgerRouter = (): Router => {
    const router = Router();
    const moneyViewers = requireRole(UserRole.OPERATOR_ADMIN, UserRole.CARRIER_DISPATCHER);

    router.get(
        '/balances',
        requireAuth,
        rateLimitCaller,
        moneyViewers,
        ledgerController.listBalances,
    );
    router.get(
        '/ledger',
        requireAuth,
        rateLimitCaller,
        moneyViewers,
        validate({ query: ledgerQuerySchema }),
        ledgerController.listLedger,
    );
    router.get(
        '/statements',
        requireAuth,
        rateLimitCaller,
        moneyViewers,
        validate({ query: statementQuerySchema }),
        ledgerController.getStatement,
    );

    return router;
};
