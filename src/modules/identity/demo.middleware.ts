import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { env } from '../../config/env.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { isReservedRecipient } from '../../infra/mail/mailer.js';
import { AppError } from '../../shared/app-error.js';
import { getAuth } from './auth.middleware.js';

export type EmailLookup = (userId: string) => Promise<string | null>;

const findUserEmail: EmailLookup = async (userId) => {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    return user?.email ?? null;
};

/**
 * Demo logins are shared by every visitor, so one of them must not change what the next one
 * finds. The access token carries no email, which costs one lookup, but only in demo mode and
 * only on the few routes that use this guard.
 */
export const createDemoGuard = (demoMode: boolean, findEmail: EmailLookup): RequestHandler => {
    return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!demoMode) {
            next();
            return;
        }

        const email = await findEmail(getAuth(res).userId);

        if (email !== null && isReservedRecipient(email)) {
            throw new AppError('FORBIDDEN', 'Shared demo accounts cannot change this', 403, {
                reason: 'DEMO_ACCOUNT',
            });
        }

        next();
    };
};

/** Runs after requireAuth. Any future password or role-change route needs it too. */
export const blockDemoAccounts: RequestHandler = createDemoGuard(env.DEMO_MODE, findUserEmail);
