import type { Request, Response } from 'express';

import type { ValidatedInput } from '../../http/validate.js';
import { AppError } from '../../shared/app-error.js';
import { getAuth } from './auth.middleware.js';
import * as authService from './auth.service.js';
import type { LoginBody, RegisterBody, VerifyEmailBody } from './identity.validation.js';
import { REFRESH_COOKIE_NAME, REFRESH_COOKIE_OPTIONS } from './token.service.js';

const readRefreshCookie = (req: Request): string | undefined => {
    const value: unknown = req.cookies[REFRESH_COOKIE_NAME];
    return typeof value === 'string' ? value : undefined;
};

const sendSession = (res: Response, issued: authService.IssuedSession): void => {
    res.cookie(REFRESH_COOKIE_NAME, issued.refreshToken, REFRESH_COOKIE_OPTIONS);
    // Responses that carry tokens must never be cached by browsers or proxies (RFC 6749, 5.1).
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ success: true, data: issued.session });
};

export const register = async (_req: Request, res: Response): Promise<void> => {
    const { body } = res.locals.input as ValidatedInput<RegisterBody>;

    await authService.register(body);

    res.status(202).json({ success: true, data: { email: body.email } });
};

export const verifyEmail = async (_req: Request, res: Response): Promise<void> => {
    const { body } = res.locals.input as ValidatedInput<VerifyEmailBody>;

    await authService.verifyEmail(body);

    res.status(204).end();
};

export const login = async (_req: Request, res: Response): Promise<void> => {
    const { body } = res.locals.input as ValidatedInput<LoginBody>;

    const issued = await authService.login(body);

    sendSession(res, issued);
};

export const refresh = async (req: Request, res: Response): Promise<void> => {
    try {
        const issued = await authService.refresh(readRefreshCookie(req));
        sendSession(res, issued);
    } catch (error) {
        // A rejected token is cleared so the browser stops replaying it; an outage (5xx) keeps it.
        if (error instanceof AppError && error.statusCode < 500) {
            res.clearCookie(REFRESH_COOKIE_NAME, REFRESH_COOKIE_OPTIONS);
        }

        throw error;
    }
};

export const logout = async (req: Request, res: Response): Promise<void> => {
    await authService.logout(readRefreshCookie(req));

    res.clearCookie(REFRESH_COOKIE_NAME, REFRESH_COOKIE_OPTIONS);
    res.status(204).end();
};

export const getMe = async (_req: Request, res: Response): Promise<void> => {
    const { userId } = getAuth(res);

    const user = await authService.getCurrentUser(userId);

    res.status(200).json({ success: true, data: user });
};
