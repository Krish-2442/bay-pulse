import type { Request, Response } from 'express';

import { env } from '../../config/env.js';
import type { ValidatedInput } from '../../http/validate.js';
import { AppError } from '../../shared/app-error.js';
import { getAuth } from './auth.middleware.js';
import * as authService from './auth.service.js';
import type {
    LoginBody,
    OAuthCallbackQuery,
    OAuthProviderParams,
    RegisterBody,
    VerifyEmailBody,
} from './identity.validation.js';
import * as oauthService from './oauth.service.js';
import { REFRESH_COOKIE_NAME, REFRESH_COOKIE_OPTIONS } from './token.service.js';

type OAuthStartInput = ValidatedInput<unknown, unknown, OAuthProviderParams>;
type OAuthCallbackInput = ValidatedInput<unknown, OAuthCallbackQuery, OAuthProviderParams>;

const loginPageUrl = (): string => new URL('/login', env.APP_ORIGIN).toString();

const readCookie = (req: Request, name: string): string | undefined => {
    const value: unknown = req.cookies[name];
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
        const issued = await authService.refresh(readCookie(req, REFRESH_COOKIE_NAME));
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
    await authService.logout(readCookie(req, REFRESH_COOKIE_NAME));

    res.clearCookie(REFRESH_COOKIE_NAME, REFRESH_COOKIE_OPTIONS);
    res.status(204).end();
};

export const startOAuth = (_req: Request, res: Response): void => {
    const { params } = res.locals.input as OAuthStartInput;
    const cookieOptions = oauthService.oauthFlowCookieOptions(params.provider);

    const { authorizationUrl, flowCookie } = oauthService.startOAuth(params.provider);

    res.cookie(oauthService.OAUTH_FLOW_COOKIE, flowCookie, cookieOptions);
    res.set('Cache-Control', 'no-store');
    res.redirect(302, authorizationUrl);
};

export const completeOAuth = async (req: Request, res: Response): Promise<void> => {
    const { params, query } = res.locals.input as OAuthCallbackInput;
    const cookieOptions = oauthService.oauthFlowCookieOptions(params.provider);
    const flowCookie = readCookie(req, oauthService.OAUTH_FLOW_COOKIE);

    // Single use: the flow cookie is cleared on success and on every failure alike.
    res.clearCookie(oauthService.OAUTH_FLOW_COOKIE, cookieOptions);
    res.set('Cache-Control', 'no-store');

    try {
        const refreshToken = await oauthService.completeOAuth(params.provider, query, flowCookie);

        res.cookie(REFRESH_COOKIE_NAME, refreshToken, REFRESH_COOKIE_OPTIONS);
        // No token ever rides in a URL; the app lands and calls /auth/refresh for its access token.
        res.redirect(302, env.APP_ORIGIN);
    } catch (error) {
        // Pressing Cancel at the provider is a normal choice, so it must not end on raw JSON.
        if (error instanceof AppError && query.error !== undefined) {
            res.redirect(302, loginPageUrl());
            return;
        }

        throw error;
    }
};

export const getMe = async (_req: Request, res: Response): Promise<void> => {
    const { userId } = getAuth(res);

    const user = await authService.getCurrentUser(userId);

    res.status(200).json({ success: true, data: user });
};
