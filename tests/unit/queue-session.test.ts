import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { BULL_BOARD_PATH } from '../../src/infra/queue/bull-board.js';
import {
    QUEUE_SESSION_COOKIE_OPTIONS,
    QUEUE_SESSION_TTL_SECONDS,
} from '../../src/modules/identity/queue-session.js';
import { createLogger } from '../../src/shared/logger.js';

// These requests are all refused before any Redis or PostgreSQL call, so no services are needed.
const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

describe('queue dashboard guard', () => {
    it('refuses the dashboard and its assets without a session cookie', async () => {
        const page = await request(app).get(BULL_BOARD_PATH);
        const asset = await request(app).get(`${BULL_BOARD_PATH}/static/js/main.js`);

        expect(page.status).toBe(401);
        expect(page.body.error.code).toBe('UNAUTHENTICATED');
        expect(asset.status).toBe(401);
    });

    it('rejects a malformed session cookie', async () => {
        const response = await request(app)
            .get(BULL_BOARD_PATH)
            .set('Cookie', 'bb_session=not-a-real-session');

        expect(response.status).toBe(401);
    });

    it('needs a bearer token to open a session', async () => {
        const response = await request(app).post('/api/v1/admin/queue-session');

        expect(response.status).toBe(401);
        expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('scopes the cookie to the dashboard path, hidden from scripts, for 15 minutes', () => {
        expect(QUEUE_SESSION_COOKIE_OPTIONS.path).toBe('/admin/queues');
        expect(QUEUE_SESSION_COOKIE_OPTIONS.httpOnly).toBe(true);
        expect(QUEUE_SESSION_COOKIE_OPTIONS.sameSite).toBe('strict');
        expect(QUEUE_SESSION_COOKIE_OPTIONS.maxAge).toBe(QUEUE_SESSION_TTL_SECONDS * 1000);
        expect(QUEUE_SESSION_TTL_SECONDS).toBe(900);
    });
});
