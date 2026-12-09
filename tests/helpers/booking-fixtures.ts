import { TZDate } from '@date-fns/tz';
import type { Express } from 'express';
import request from 'supertest';

import { UserRole, type DoorType } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { signAccessToken } from '../../src/modules/identity/token.service.js';
import { addCalendarDays, localDateOf, toUtcIso } from '../../src/shared/facility-time.js';
import { newId } from '../../src/shared/ids.js';
import { facilityData, plusMinutes, time, uniqueEmail } from './db-fixtures.js';
import { createOrganization, grantPro } from './redis-fixtures.js';

/** A real user row (appointment events reference users) with a signed access token. */
export interface Member {
    userId: string;
    orgId: string;
    bearer: string;
}

export interface BookingYard {
    operatorId: string;
    carrierId: string;
    facilityId: string;
    timezone: string;
    dryDoorIds: string[];
    dispatcher: Member;
    admin: Member;
    clerk: Member;
}

export interface YardOptions {
    dryDoors?: number;
    maxDailyAppointments?: number;
    timezone?: string;
    closesAt?: string;
    pro?: boolean;
}

export interface BookingBody {
    startsAt: string;
    doorType: DoorType;
    slotCount: number;
    palletCount: number;
    loadReference: string;
}

export const IST = 'Asia/Kolkata';

export const memberOf = async (orgId: string, role: UserRole): Promise<Member> => {
    const user = await prisma.user.create({
        data: {
            email: uniqueEmail(),
            displayName: 'Priya Shinde',
            organizationId: orgId,
            role,
            emailVerifiedAt: new Date(),
        },
    });
    const accessToken = await signAccessToken({ userId: user.id, role, orgId });

    return { userId: user.id, orgId, bearer: `Bearer ${accessToken}` };
};

/** Operator + carrier + one facility (06:00-22:00, 30-minute slots, max 4 per booking). */
export const createBookingYard = async (options: YardOptions = {}): Promise<BookingYard> => {
    const timezone = options.timezone ?? IST;
    const operatorId = await createOrganization('OPERATOR');
    const carrierId = await createOrganization('CARRIER');

    if (options.pro === true) {
        await grantPro(operatorId);
    }

    const facility = await prisma.facility.create({
        data: {
            ...facilityData(operatorId),
            timezone,
            closesAt: time(options.closesAt ?? '22:00'),
            maxDailyAppointments: options.maxDailyAppointments ?? 200,
        },
    });

    // Created one by one so UUIDv7 ids (and therefore "first free door") follow D01, D02, ...
    const dryDoorIds: string[] = [];
    const doorCount = options.dryDoors ?? 2;

    for (let index = 1; index <= doorCount; index += 1) {
        const door = await prisma.dockDoor.create({
            data: { facilityId: facility.id, code: `D0${index}`, doorType: 'DRY' },
        });
        dryDoorIds.push(door.id);
    }

    return {
        operatorId,
        carrierId,
        facilityId: facility.id,
        timezone,
        dryDoorIds,
        dispatcher: await memberOf(carrierId, UserRole.CARRIER_DISPATCHER),
        admin: await memberOf(operatorId, UserRole.OPERATOR_ADMIN),
        clerk: await memberOf(operatorId, UserRole.GATE_CLERK),
    };
};

/** The yard's DRY door at `index` (D01 is 0), in creation and therefore id order. */
export const dryDoor = (yard: BookingYard, index: number): string => {
    const doorId = yard.dryDoorIds[index];

    if (doorId === undefined) {
        throw new Error(`The yard has no DRY door at index ${index}`);
    }

    return doorId;
};

/** Facility-local date `daysAhead` of today in the zone. */
export const localDay = (timezone: string, daysAhead: number): string => {
    return addCalendarDays(localDateOf(new Date(), timezone), daysAhead);
};

/** UTC `Z` instant of a facility-local wall-clock time, the format clients send. */
export const atLocal = (date: string, clockTime: string, timezone: string): string => {
    const local = new TZDate(
        Number(date.slice(0, 4)),
        Number(date.slice(5, 7)) - 1,
        Number(date.slice(8, 10)),
        Number(clockTime.slice(0, 2)),
        Number(clockTime.slice(3, 5)),
        timezone,
    );

    return toUtcIso(local);
};

/** Shorthand: the instant of `clockTime` on the local date `daysAhead` of today. */
export const slotAt = (timezone: string, daysAhead: number, clockTime: string): string => {
    return atLocal(localDay(timezone, daysAhead), clockTime, timezone);
};

/**
 * A fixed-offset zone whose local hour is `hour` right now, so walk-in and notice tests never
 * depend on when the suite runs. Etc/GMT signs are inverted: UTC+5 is "Etc/GMT-5".
 */
export const zoneWhereLocalHourIs = (hour: number): string => {
    const offset = hour - new Date().getUTCHours();

    if (offset === 0) {
        return 'Etc/GMT';
    }

    return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`;
};

export const newIdempotencyKey = (): string => `test-${newId()}`;

export const bookingBody = (
    startsAt: string,
    overrides: Partial<BookingBody> = {},
): BookingBody => {
    return {
        startsAt,
        doorType: 'DRY',
        slotCount: 1,
        palletCount: 12,
        loadReference: 'PO-48213',
        ...overrides,
    };
};

export const postBooking = (
    app: Express,
    yard: BookingYard,
    body: BookingBody,
    key: string = newIdempotencyKey(),
) => {
    return request(app)
        .post(`/api/v1/facilities/${yard.facilityId}/appointments`)
        .set('Authorization', yard.dispatcher.bearer)
        .set('Idempotency-Key', key)
        .send(body);
};

export const postReschedule = (
    app: Express,
    member: Member,
    appointmentId: string,
    body: { startsAt: string; slotCount: number },
    key: string = newIdempotencyKey(),
) => {
    return request(app)
        .post(`/api/v1/appointments/${appointmentId}/reschedule`)
        .set('Authorization', member.bearer)
        .set('Idempotency-Key', key)
        .send(body);
};

export const postCancel = (app: Express, member: Member, appointmentId: string) => {
    return request(app)
        .post(`/api/v1/appointments/${appointmentId}/cancel`)
        .set('Authorization', member.bearer)
        .send({ reason: 'Truck broke down' });
};

/** Inserts a confirmed booking directly, for times the API would refuse (inside the window). */
export const seedAppointment = async (
    yard: BookingYard,
    dockDoorId: string,
    startsAt: string,
    minutes = 30,
): Promise<string> => {
    const appointment = await prisma.appointment.create({
        data: {
            dockDoorId,
            carrierOrgId: yard.carrierId,
            startsAt: new Date(startsAt),
            endsAt: plusMinutes(new Date(startsAt), minutes),
            palletCount: 10,
            loadReference: 'PO-SEEDED',
        },
    });

    return appointment.id;
};
