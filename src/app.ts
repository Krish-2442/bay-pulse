import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';

import { env } from './config/env.js';
import { errorHandler, notFound } from './http/error-handler.js';
import {
    closeConnectionsWhileDraining,
    createHealthRouter,
    type ReadinessProbe,
} from './http/health.js';
import { createApiDocsRouter } from './http/openapi-document.js';
import { requestId } from './http/request-id.js';
import { createRequestLogger } from './http/request-logger.js';
import {
    boardWriteGuard,
    BULL_BOARD_PATH,
    bullBoardContentSecurityPolicy,
    queueDashboard,
} from './infra/queue/bull-board.js';
import { createAppointmentsRouter } from './modules/appointments/appointments.routes.js';
import { createBillingRouter } from './modules/billing/billing.routes.js';
import { createPaymentsRouter } from './modules/billing/payments.routes.js';
import {
    RAZORPAY_WEBHOOK_PATH,
    receiveRazorpayWebhook,
} from './modules/billing/razorpay-webhook.controller.js';
import { createFacilitiesRouter } from './modules/facilities/facilities.routes.js';
import { createAuthRouter } from './modules/identity/auth.routes.js';
import { createOrgsRouter } from './modules/identity/orgs.routes.js';
import { requireQueueSession } from './modules/identity/queue-session.js';
import { createLedgerRouter } from './modules/ledger/ledger.routes.js';
import { createStreamRouter } from './modules/stream/stream.routes.js';

export interface AppDependencies {
    logger: Logger;
    readiness: ReadinessProbe;
}

export const createApp = ({ logger, readiness }: AppDependencies): Express => {
    const app = express();

    // Only the host's own proxies are trusted; rate limits read visitor IPs via clientIp().
    app.set('trust proxy', env.TRUST_PROXY_HOPS);

    app.use(requestId);
    app.use(createRequestLogger(logger));
    app.use(closeConnectionsWhileDraining(readiness));
    app.use(helmet());
    app.use(cors({ origin: env.CORS_ORIGINS, credentials: true }));

    // Registered before express.json(): the HMAC must be computed over the exact bytes received.
    app.post(
        RAZORPAY_WEBHOOK_PATH,
        express.raw({ type: 'application/json', limit: '100kb' }),
        receiveRazorpayWebhook,
    );

    app.use(express.json({ limit: '100kb' }));
    app.use(cookieParser());

    app.use(createHealthRouter(readiness));
    app.use(createApiDocsRouter());

    // The session check runs first: no part of the dashboard, not even its assets, loads without it.
    app.use(
        BULL_BOARD_PATH,
        requireQueueSession,
        boardWriteGuard,
        bullBoardContentSecurityPolicy,
        queueDashboard,
    );

    app.use('/api/v1', createAuthRouter());
    app.use('/api/v1', createOrgsRouter());
    app.use('/api/v1', createFacilitiesRouter());
    app.use('/api/v1', createAppointmentsRouter());
    app.use('/api/v1', createLedgerRouter());
    app.use('/api/v1', createPaymentsRouter());
    app.use('/api/v1', createBillingRouter());
    app.use('/api/v1', createStreamRouter());

    app.use(notFound);
    app.use(errorHandler);

    return app;
};
