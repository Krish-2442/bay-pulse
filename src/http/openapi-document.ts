import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { Scalar, type ApiReferenceConfiguration } from '@scalar/express-api-reference';
import {
    Router,
    type NextFunction,
    type Request,
    type RequestHandler,
    type Response,
} from 'express';
import helmet from 'helmet';
import { createDocument } from 'zod-openapi';

import { appointmentsPaths } from './openapi/appointments.openapi.js';
import { billingPaths } from './openapi/billing.openapi.js';
import { facilitiesPaths } from './openapi/facilities.openapi.js';
import { identityPaths } from './openapi/identity.openapi.js';
import { ledgerPaths } from './openapi/ledger.openapi.js';
import { streamPaths } from './openapi/stream.openapi.js';

export const OPENAPI_JSON_PATH = '/api/openapi.json';
export const API_DOCS_PATH = '/api/docs';

// Exact version: a new CDN release can never change the code that runs on the docs page.
export const SCALAR_BUNDLE_URL =
    'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.86.1/dist/browser/standalone.js';

const SCALAR_OPTIONS: Partial<ApiReferenceConfiguration> = {
    url: OPENAPI_JSON_PATH,
    cdn: SCALAR_BUNDLE_URL,
    pageTitle: 'BayPulse API Reference',
    // Keep the page self-contained: no telemetry, hosted AI features or third-party font requests.
    telemetry: false,
    withDefaultFonts: false,
    agent: { disabled: true },
    mcp: { disabled: true },
    showDeveloperTools: 'never',
};

export const buildOpenApiDocument = () => {
    return createDocument({
        openapi: '3.1.0',
        info: {
            title: 'BayPulse API',
            version: '1.0.0',
            description:
                'Dock appointment scheduling, live yard operations and carrier billing. ' +
                'Every JSON response uses `{ success, data }` or the `ErrorEnvelope` shape.',
        },
        // Relative to wherever the document is served, so examples work locally and in production.
        servers: [{ url: '/', description: 'This server' }],
        tags: [
            { name: 'Auth', description: 'Registration, login, refresh rotation and OAuth' },
            { name: 'Account', description: 'The signed-in user and onboarding' },
            { name: 'Team', description: 'Invitations and organization members' },
            { name: 'Platform admin', description: 'Cross-tenant operations (PLATFORM_ADMIN)' },
            { name: 'Facilities', description: 'Facilities, dock doors and booking-code lookup' },
            { name: 'Availability', description: 'Free-door counts per slot' },
            { name: 'Appointments', description: 'Booking, walk-ins, rescheduling and cancelling' },
            { name: 'Yard', description: 'Live Yard Board and gate-to-departure transitions' },
            { name: 'Ledger', description: 'Balances, ledger lines and monthly statements' },
            { name: 'Payments', description: 'Carrier settlement checkouts, history and receipts' },
            { name: 'Billing', description: 'Pro plan subscription and outbound webhook endpoint' },
            { name: 'Webhooks', description: 'Signed calls from the payment gateway (no login)' },
            { name: 'Live updates', description: 'Single-use stream tickets and SSE streams' },
        ],
        components: {
            securitySchemes: {
                bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
                refreshCookie: { type: 'apiKey', in: 'cookie', name: 'rt' },
            },
        },
        paths: {
            ...identityPaths,
            ...facilitiesPaths,
            ...appointmentsPaths,
            ...ledgerPaths,
            ...billingPaths,
            ...streamPaths,
        },
    });
};

const assignCspNonce = (_req: Request, res: Response, next: NextFunction): void => {
    res.locals.cspNonce = randomBytes(16).toString('base64');

    // A cached copy would replay an old nonce, so the page is never stored.
    res.setHeader('Cache-Control', 'no-store');
    next();
};

const nonceSource = (_req: IncomingMessage, res: ServerResponse): string => {
    // helmet types the response as the raw Node object; at runtime it is Express's Response.
    return `'nonce-${(res as Response).locals.cspNonce}'`;
};

// Overrides only script-src on top of helmet's defaults: the bundle and the inline boot script
// run because they carry this request's nonce, and nothing else can.
const docsContentSecurityPolicy = helmet.contentSecurityPolicy({
    directives: {
        scriptSrc: ["'self'", nonceSource],
        // Cloudflare Pages and Render already serve only HTTPS; on http://localhost Safari would
        // upgrade the spec fetch to https and fail.
        upgradeInsecureRequests: null,
    },
});

const renderApiReference = (req: Request, res: Response, next: NextFunction): void => {
    // Scalar types its handler for routes without params; this route has none.
    const handler = Scalar({ ...SCALAR_OPTIONS, nonce: res.locals.cspNonce }) as RequestHandler;
    handler(req, res, next);
};

export const createApiDocsRouter = (): Router => {
    const router = Router();
    const document = buildOpenApiDocument();

    router.get(OPENAPI_JSON_PATH, (_req, res) => {
        // Revalidate on every load: unchanged documents cost a 304, a deploy is visible at once.
        res.setHeader('Cache-Control', 'no-cache');
        res.json(document);
    });

    router.get(API_DOCS_PATH, assignCspNonce, docsContentSecurityPolicy, renderApiReference);

    // Browsers ask for a tab icon when they open the docs page; the API has none to serve.
    router.get('/favicon.ico', (_req, res) => {
        res.status(204).end();
    });

    return router;
};
