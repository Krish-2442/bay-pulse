import type { Request, RequestHandler, Response, Router } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { createBoardWriteGuard } from '../../src/infra/queue/bull-board.js';
import { createAppointmentsRouter } from '../../src/modules/appointments/appointments.routes.js';
import { createBillingRouter } from '../../src/modules/billing/billing.routes.js';
import { createFacilitiesRouter } from '../../src/modules/facilities/facilities.routes.js';
import { createAuthRouter } from '../../src/modules/identity/auth.routes.js';
import {
    blockDemoAccounts,
    createDemoGuard,
    type EmailLookup,
} from '../../src/modules/identity/demo.middleware.js';
import { createOrgsRouter } from '../../src/modules/identity/orgs.routes.js';

interface RouteInfo {
    name: string;
    guarded: boolean;
}

const routesOf = (router: Router): RouteInfo[] => {
    const routes: RouteInfo[] = [];

    for (const layer of router.stack) {
        const route = layer.route;

        if (route === undefined) {
            continue;
        }

        const method = route.stack[0]?.method ?? '';
        const guarded = route.stack.some((item) => (item.handle as unknown) === blockDemoAccounts);
        routes.push({ name: `${method.toUpperCase()} ${route.path}`, guarded });
    }

    return routes;
};

const allRoutes = [
    ...routesOf(createAuthRouter()),
    ...routesOf(createOrgsRouter()),
    ...routesOf(createFacilitiesRouter()),
    ...routesOf(createBillingRouter()),
    ...routesOf(createAppointmentsRouter()),
];

const callGuard = async (guard: RequestHandler) => {
    const next = vi.fn();
    const res = { locals: { auth: { userId: 'user-1', role: null, orgId: null } } };

    await guard({} as Request, res as unknown as Response, next);
    return next;
};

describe('demo account guard', () => {
    it('refuses a shared .test account in demo mode', async () => {
        const guard = createDemoGuard(true, async () => 'ananya.kulkarni@sahyadriagro.test');

        await expect(callGuard(guard)).rejects.toMatchObject({
            code: 'FORBIDDEN',
            statusCode: 403,
            details: { reason: 'DEMO_ACCOUNT' },
        });
    });

    it('lets a visitor who registered their own account through', async () => {
        const guard = createDemoGuard(true, async () => 'owner@warehouse.in');

        expect(await callGuard(guard)).toHaveBeenCalledOnce();
    });

    it('does not even look the user up outside demo mode', async () => {
        const findEmail = vi.fn<EmailLookup>(async () => 'gate.bhiwandi@sahyadriagro.test');

        expect(await callGuard(createDemoGuard(false, findEmail))).toHaveBeenCalledOnce();
        expect(findEmail).not.toHaveBeenCalled();
    });

    it('protects every route that could spoil the demo for the next visitor', () => {
        const guarded = allRoutes.filter((route) => route.guarded).map((route) => route.name);

        expect(guarded.sort()).toEqual([
            'DELETE /team/:userId',
            'DELETE /webhook-endpoint',
            'PATCH /admin/organizations/:id',
            'PATCH /facilities/:fid',
            'PATCH /facilities/:fid/doors/:doorId',
            'POST /facilities',
            'POST /facilities/:fid/doors',
            'POST /invitations',
            'PUT /webhook-endpoint',
        ]);
    });

    it('has no unguarded password or role-change route', () => {
        const sensitive = allRoutes.filter((route) => {
            return /password|role/i.test(route.name) || route.name.startsWith('PATCH /team');
        });

        expect(sensitive.filter((route) => !route.guarded)).toEqual([]);
    });
});

describe('read-only queue dashboard', () => {
    const passes = (readOnly: boolean, method: string): boolean => {
        const next = vi.fn();
        createBoardWriteGuard(readOnly)({ method } as Request, {} as Response, next);
        return next.mock.calls.length === 1;
    };

    it('serves reads and refuses every write in demo mode', () => {
        expect(passes(true, 'GET')).toBe(true);
        expect(passes(true, 'HEAD')).toBe(true);

        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
            expect(() => passes(true, method)).toThrow(/read-only/);
        }
    });

    it('allows writes when demo mode is off', () => {
        expect(passes(false, 'PUT')).toBe(true);
    });
});
