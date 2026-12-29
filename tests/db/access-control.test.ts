import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { createLogger } from '../../src/shared/logger.js';
import {
    createBookingYard,
    dryDoor,
    seedAppointment,
    slotAt,
    type BookingYard,
} from '../helpers/booking-fixtures.js';
import { callerFor } from '../helpers/redis-fixtures.js';

type Actor =
    | 'operator admin'
    | 'gate clerk'
    | 'dispatcher'
    | 'platform admin'
    | 'other operator admin'
    | 'other gate clerk'
    | 'other dispatcher';

interface DenialCase {
    actor: Actor;
    method: 'get' | 'post' | 'patch' | 'delete';
    route: string;
    body?: object;
    status: 403 | 404;
}

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

let yard: BookingYard;
let appointmentId = '';
const bearers = new Map<Actor, string>();

beforeAll(async () => {
    await redis.connect();

    yard = await createBookingYard();
    const otherYard = await createBookingYard();
    const startsAt = slotAt(yard.timezone, 2, '10:00');
    appointmentId = await seedAppointment(yard, dryDoor(yard, 0), startsAt);

    bearers.set('operator admin', yard.admin.bearer);
    bearers.set('gate clerk', yard.clerk.bearer);
    bearers.set('dispatcher', yard.dispatcher.bearer);
    bearers.set('platform admin', (await callerFor(null, 'PLATFORM_ADMIN')).bearer);
    bearers.set('other operator admin', otherYard.admin.bearer);
    bearers.set('other gate clerk', otherYard.clerk.bearer);
    bearers.set('other dispatcher', otherYard.dispatcher.bearer);
});

afterAll(async () => {
    await closeRedis();
});

// 403 = the role may never do this; 404 = the role may, but not on another tenant's record.
const CASES: DenialCase[] = [
    {
        actor: 'operator admin',
        method: 'patch',
        route: '/admin/organizations/:operator',
        body: { status: 'SUSPENDED' },
        status: 403,
    },
    {
        actor: 'gate clerk',
        method: 'patch',
        route: '/admin/organizations/:operator',
        body: { status: 'SUSPENDED' },
        status: 403,
    },
    {
        actor: 'dispatcher',
        method: 'patch',
        route: '/admin/organizations/:operator',
        body: { status: 'SUSPENDED' },
        status: 403,
    },
    { actor: 'gate clerk', method: 'delete', route: '/team/:admin', status: 403 },
    { actor: 'other operator admin', method: 'delete', route: '/team/:clerk', status: 404 },
    { actor: 'dispatcher', method: 'delete', route: '/team/:clerk', status: 404 },
    { actor: 'dispatcher', method: 'get', route: '/carriers?q=Org', status: 403 },
    {
        actor: 'gate clerk',
        method: 'patch',
        route: '/facilities/:facility',
        body: { graceMinutes: 0 },
        status: 403,
    },
    {
        actor: 'other operator admin',
        method: 'patch',
        route: '/facilities/:facility',
        body: { graceMinutes: 0 },
        status: 404,
    },
    { actor: 'dispatcher', method: 'get', route: '/facilities/:facility/board', status: 403 },
    { actor: 'dispatcher', method: 'post', route: '/appointments/:id/check-in', status: 403 },
    { actor: 'platform admin', method: 'post', route: '/appointments/:id/check-in', status: 403 },
    { actor: 'other gate clerk', method: 'post', route: '/appointments/:id/check-in', status: 404 },
    {
        actor: 'gate clerk',
        method: 'post',
        route: '/appointments/:id/cancel',
        body: {},
        status: 403,
    },
    {
        actor: 'other dispatcher',
        method: 'post',
        route: '/appointments/:id/cancel',
        body: {},
        status: 404,
    },
    {
        actor: 'gate clerk',
        method: 'post',
        route: '/appointments/:id/waive-fee',
        body: { reason: 'Gate was blocked' },
        status: 403,
    },
    { actor: 'other dispatcher', method: 'get', route: '/appointments/:id', status: 404 },
    { actor: 'other dispatcher', method: 'get', route: '/appointments/:id/gate-pass', status: 404 },
    { actor: 'gate clerk', method: 'get', route: '/ledger', status: 403 },
];

const pathOf = (route: string): string => {
    return route
        .replace(':operator', yard.operatorId)
        .replace(':admin', yard.admin.userId)
        .replace(':clerk', yard.clerk.userId)
        .replace(':facility', yard.facilityId)
        .replace(':id', appointmentId);
};

describe('role and cross-tenant denials', () => {
    it.each(CASES)('answers $status to $actor on $method $route', async (denial) => {
        const response = await request(app)
            [denial.method](`/api/v1${pathOf(denial.route)}`)
            .set('Authorization', bearers.get(denial.actor) ?? '')
            .send(denial.body);

        expect(response.status).toBe(denial.status);
        expect(response.body.error.code).toBe(denial.status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');
    });

    it('changed nothing along the way', async () => {
        const operator = await prisma.organization.findUniqueOrThrow({
            where: { id: yard.operatorId },
        });
        const facility = await prisma.facility.findUniqueOrThrow({
            where: { id: yard.facilityId },
        });
        const appointment = await prisma.appointment.findUniqueOrThrow({
            where: { id: appointmentId },
        });

        expect(operator.status).toBe('ACTIVE');
        expect(await prisma.user.count({ where: { organizationId: yard.operatorId } })).toBe(2);
        expect(facility.graceMinutes).toBe(15);
        expect(appointment.status).toBe('CONFIRMED');
    });
});
