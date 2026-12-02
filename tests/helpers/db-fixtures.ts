import { randomBytes, randomInt } from 'node:crypto';

import pg from 'pg';

import type { Prisma } from '../../src/generated/prisma/client.js';
import type { AppointmentStatus } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import type { Tx } from '../../src/infra/db/tx.js';
import { newId } from '../../src/shared/ids.js';

const migrateUrl = process.env.MIGRATE_DATABASE_URL;

if (migrateUrl === undefined) {
    throw new Error('MIGRATE_DATABASE_URL must point at the test database');
}

// Owner connection: proves triggers bind even the table owner, and inspects the app role's grants.
export const ownerPool = new pg.Pool({ connectionString: migrateUrl, max: 2 });

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const randomCode = (length: number): string =>
    Array.from({ length }, () => CODE_ALPHABET.charAt(randomInt(CODE_ALPHABET.length))).join('');

export const bookingCode = (): string => `${randomCode(4)}-${randomCode(4)}`;

export const gatewayOrderId = (): string => `order_${randomCode(14)}`;

export const tokenHash = (): string => randomBytes(32).toString('hex');

export const uniqueEmail = (): string => `user.${newId()}@example.com`;

export const time = (hhmm: string): Date => new Date(`1970-01-01T${hhmm}:00.000Z`);

export const plusMinutes = (from: Date, minutes: number): Date =>
    new Date(from.getTime() + minutes * 60_000);

export const failureOf = async (operation: Promise<unknown>): Promise<unknown> => {
    try {
        await operation;
    } catch (error) {
        return error;
    }

    throw new Error('Expected the operation to fail');
};

export const isRejected = (
    result: PromiseSettledResult<unknown>,
): result is PromiseRejectedResult => result.status === 'rejected';

export interface Yard {
    operatorId: string;
    carrierId: string;
    facilityId: string;
    doorIds: [string, string];
}

interface BookingInput {
    dockDoorId: string;
    startsAt: Date;
    minutes?: number;
    status?: AppointmentStatus;
    palletCount?: number;
}

export const facilityData = (organizationId: string): Prisma.FacilityUncheckedCreateInput => ({
    organizationId,
    name: 'Bhiwandi DC-1',
    timezone: 'Asia/Kolkata',
    bookingCode: bookingCode(),
    opensAt: time('06:00'),
    closesAt: time('22:00'),
    slotMinutes: 30,
    maxSlotsPerBooking: 4,
    graceMinutes: 15,
    freeMinutes: 120,
    lateCancelWindowMinutes: 240,
    maxDailyAppointments: 200,
    detentionBlockPaise: 50_000,
    lumperPalletPaise: 2_500,
    noShowFeePaise: 150_000,
    lateCancelFeePaise: 75_000,
});

export const createYard = async (): Promise<Yard> => {
    const operator = await prisma.organization.create({
        data: { type: 'OPERATOR', name: 'Sahyadri Agro Foods' },
    });
    const carrier = await prisma.organization.create({
        data: { type: 'CARRIER', name: 'Deccan Freight Lines' },
    });
    const facility = await prisma.facility.create({ data: facilityData(operator.id) });
    const doorOne = await prisma.dockDoor.create({
        data: { facilityId: facility.id, code: 'D01', doorType: 'DRY' },
    });
    const doorTwo = await prisma.dockDoor.create({
        data: { facilityId: facility.id, code: 'D02', doorType: 'DRY' },
    });

    return {
        operatorId: operator.id,
        carrierId: carrier.id,
        facilityId: facility.id,
        doorIds: [doorOne.id, doorTwo.id],
    };
};

export const bookAppointment = (yard: Yard, booking: BookingInput, client: Tx = prisma) => {
    const { dockDoorId, startsAt, minutes = 30, status = 'CONFIRMED', palletCount = 12 } = booking;

    return client.appointment.create({
        data: {
            dockDoorId,
            carrierOrgId: yard.carrierId,
            startsAt,
            endsAt: plusMinutes(startsAt, minutes),
            palletCount,
            loadReference: 'PO-48213',
            status,
        },
    });
};
