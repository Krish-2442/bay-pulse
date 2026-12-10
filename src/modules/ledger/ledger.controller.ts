import type { Request, Response } from 'express';

import type { ValidatedInput } from '../../http/validate.js';
import { getAuth } from '../identity/auth.middleware.js';
import * as ledgerService from './ledger.service.js';
import type { LedgerQuery } from './ledger.validation.js';

export const listBalances = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);

    const balances = await ledgerService.listBalances(auth);

    res.status(200).json({ success: true, data: balances });
};

export const listLedger = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { query } = res.locals.input as ValidatedInput<unknown, LedgerQuery>;

    const page = await ledgerService.listLedger(auth, query);

    res.status(200).json({ success: true, data: page });
};
