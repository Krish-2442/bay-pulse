import { beforeAll, describe, expect, it } from 'vitest';

import type { Prisma } from '../../src/generated/prisma/client.js';
import type { AppointmentEventType } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { withTx } from '../../src/infra/db/tx.js';
import { newId } from '../../src/shared/ids.js';
import { mapDatabaseError, readDatabaseError, SqlState } from '../../src/shared/pg-errors.js';
import {
    bookAppointment,
    createYard,
    facilityData,
    failureOf,
    gatewayOrderId,
    isRejected,
    plusMinutes,
    time,
    tokenHash,
    uniqueEmail,
    type Yard,
} from '../helpers/db-fixtures.js';

const SLOT = new Date('2030-03-04T04:30:00.000Z');
const DAY = 24 * 60;
const HOOK = 'https://hooks.example.com/baypulse';

const tokenData = (userId: string): Prisma.RefreshTokenUncheckedCreateInput => ({
    userId,
    familyId: newId(),
    tokenHash: tokenHash(),
    expiresAt: plusMinutes(SLOT, 7 * DAY),
});

describe('appointments_no_overlap_per_door', () => {
    let yard: Yard;

    beforeAll(async () => {
        yard = await createYard();
    });

    it('rejects an overlapping live booking on one door as 409 SLOT_UNAVAILABLE', async () => {
        const [door] = yard.doorIds;
        await bookAppointment(yard, { dockDoorId: door, startsAt: SLOT, minutes: 60 });

        const error = await failureOf(
            bookAppointment(yard, { dockDoorId: door, startsAt: plusMinutes(SLOT, 30) }),
        );

        expect(readDatabaseError(error)).toMatchObject({
            sqlState: SqlState.EXCLUSION_VIOLATION,
            constraint: 'appointments_no_overlap_per_door',
        });
        expect(mapDatabaseError(error)).toMatchObject({
            code: 'SLOT_UNAVAILABLE',
            statusCode: 409,
        });
    });

    it('allows back-to-back slots, other doors and overlaps with released bookings', async () => {
        const [door, otherDoor] = yard.doorIds;
        const startsAt = plusMinutes(SLOT, DAY);

        await bookAppointment(yard, { dockDoorId: door, startsAt });
        await bookAppointment(yard, { dockDoorId: door, startsAt: plusMinutes(startsAt, 30) });
        await bookAppointment(yard, { dockDoorId: otherDoor, startsAt });
        await bookAppointment(yard, { dockDoorId: door, startsAt, status: 'CANCELLED' });
        await bookAppointment(yard, { dockDoorId: door, startsAt, status: 'NO_SHOW' });

        const onDoor = await prisma.appointment.count({ where: { dockDoorId: door, startsAt } });
        expect(onDoor).toBe(3);
    });

    it('lets exactly one of ten concurrent bookings for the same slot win', async () => {
        const [, door] = yard.doorIds;
        const startsAt = plusMinutes(SLOT, 2 * DAY);

        // Two conflicting inserts on a gist exclusion constraint can wait on each other (40P01),
        // so each attempt runs inside withTx and retries exactly like the real booking path.
        const attempts = Array.from({ length: 10 }, () =>
            withTx((tx) => bookAppointment(yard, { dockDoorId: door, startsAt }, tx)),
        );
        const losers = (await Promise.allSettled(attempts)).filter(isRejected);
        const codes = losers.map((result) => mapDatabaseError(result.reason)?.code);

        expect(codes).toEqual(Array(9).fill('SLOT_UNAVAILABLE'));
        expect(await prisma.appointment.count({ where: { dockDoorId: door, startsAt } })).toBe(1);
    });
});

describe('one_truck_at_each_door', () => {
    it('lets only one of five checked-in trucks onto the same door at once', async () => {
        const yard = await createYard();
        const [door] = yard.doorIds;
        const trucks = await Promise.all(
            [0, 1, 2, 3, 4].map((slot) =>
                bookAppointment(yard, {
                    dockDoorId: door,
                    startsAt: plusMinutes(SLOT, slot * 30),
                    status: 'CHECKED_IN',
                }),
            ),
        );

        const moves = trucks.map((truck) =>
            prisma.appointment.update({
                where: { id: truck.id },
                data: { status: 'AT_DOOR' },
            }),
        );
        const blocked = (await Promise.allSettled(moves)).filter(isRejected);
        const codes = blocked.map((result) => mapDatabaseError(result.reason)?.code);
        const atDoor = await prisma.appointment.count({
            where: { dockDoorId: door, status: 'AT_DOOR' },
        });

        expect(codes).toEqual(Array(4).fill('DOOR_OCCUPIED'));
        expect(atDoor).toBe(1);
    });
});

describe('appointment_events_lifecycle_once', () => {
    it('records each lifecycle event once but repeats operational events', async () => {
        const yard = await createYard();
        const appointment = await bookAppointment(yard, {
            dockDoorId: yard.doorIds[0],
            startsAt: SLOT,
        });
        const record = (eventType: AppointmentEventType) =>
            prisma.appointmentEvent.create({ data: { appointmentId: appointment.id, eventType } });

        await record('CONFIRMED');
        await record('RESCHEDULED');
        await record('RESCHEDULED');

        const error = await failureOf(record('CONFIRMED'));

        expect(readDatabaseError(error)).toMatchObject({
            sqlState: SqlState.UNIQUE_VIOLATION,
            constraint: 'appointment_events_lifecycle_once',
        });
    });
});

describe('subscriptions_no_overlap_per_org', () => {
    it('rejects overlapping paid periods but accepts back-to-back and pending ones', async () => {
        const { operatorId } = await createYard();
        const paidPeriod = (periodStart: Date): Prisma.SubscriptionUncheckedCreateInput => ({
            organizationId: operatorId,
            plan: 'PRO',
            periodStart,
            periodEnd: plusMinutes(periodStart, 30 * DAY),
        });

        await prisma.subscription.create({ data: paidPeriod(SLOT) });
        await prisma.subscription.create({ data: paidPeriod(plusMinutes(SLOT, 30 * DAY)) });
        await prisma.subscription.create({ data: { organizationId: operatorId, plan: 'PRO' } });
        await prisma.subscription.create({ data: { organizationId: operatorId, plan: 'PRO' } });

        const error = await failureOf(
            prisma.subscription.create({ data: paidPeriod(plusMinutes(SLOT, 15 * DAY)) }),
        );

        expect(readDatabaseError(error)).toMatchObject({
            sqlState: SqlState.EXCLUSION_VIOLATION,
            constraint: 'subscriptions_no_overlap_per_org',
        });
    });
});

describe('CHECK constraints', () => {
    let yard: Yard;
    let appointmentId: string;
    let eventId: string;
    let memberId: string;
    let tokenId: string;

    beforeAll(async () => {
        yard = await createYard();

        const appointment = await bookAppointment(yard, {
            dockDoorId: yard.doorIds[0],
            startsAt: SLOT,
        });
        const event = await prisma.appointmentEvent.create({
            data: { appointmentId: appointment.id, eventType: 'CONFIRMED' },
        });
        const member = await prisma.user.create({
            data: {
                email: uniqueEmail(),
                displayName: 'Gate Clerk',
                organizationId: yard.operatorId,
                role: 'GATE_CLERK',
            },
        });
        const token = await prisma.refreshToken.create({ data: tokenData(member.id) });

        appointmentId = appointment.id;
        eventId = event.id;
        memberId = member.id;
        tokenId = token.id;
    });

    const organization = (data: Prisma.OrganizationCreateInput) =>
        prisma.organization.create({ data });

    const user = (data: Prisma.UserUncheckedCreateInput) => prisma.user.create({ data });

    const token = (overrides: Partial<Prisma.RefreshTokenUncheckedCreateInput>) =>
        prisma.refreshToken.create({ data: { ...tokenData(memberId), ...overrides } });

    const subscription = (overrides: Partial<Prisma.SubscriptionUncheckedCreateInput>) =>
        prisma.subscription.create({
            data: { organizationId: yard.operatorId, plan: 'PRO', ...overrides },
        });

    const facility = (overrides: Partial<Prisma.FacilityUncheckedCreateInput>) =>
        prisma.facility.create({ data: { ...facilityData(yard.operatorId), ...overrides } });

    const appointment = (overrides: { minutes?: number; palletCount?: number }) =>
        bookAppointment(yard, { dockDoorId: yard.doorIds[1], startsAt: SLOT, ...overrides });

    const payment = (overrides: Partial<Prisma.PaymentUncheckedCreateInput>) =>
        prisma.payment.create({
            data: {
                appointmentId,
                amountPaise: 25_000,
                gatewayOrderId: gatewayOrderId(),
                ...overrides,
            },
        });

    // Each row breaks exactly one rule, so the reported constraint name is deterministic.
    const violations: Record<string, () => Promise<unknown>> = {
        organizations_webhook_pair_check: () =>
            organization({ type: 'OPERATOR', name: 'Half Hook', webhookUrl: HOOK }),
        organizations_webhook_operator_only_check: () =>
            organization({
                type: 'CARRIER',
                name: 'Hooked Carrier',
                webhookUrl: HOOK,
                webhookSecretEnc: 'v1:sealed',
            }),
        users_email_lowercase_check: () =>
            user({ email: 'Ops.Lead@Example.com', displayName: 'Ops Lead' }),
        users_org_role_check: () =>
            user({ email: uniqueEmail(), displayName: 'No Role', organizationId: yard.operatorId }),
        refresh_tokens_token_hash_hex_check: () => token({ tokenHash: 'Z'.repeat(64) }),
        refresh_tokens_replacement_revoked_check: () => token({ replacedById: tokenId }),
        subscriptions_period_pair_check: () => subscription({ periodStart: SLOT }),
        subscriptions_period_order_check: () =>
            subscription({ periodStart: SLOT, periodEnd: plusMinutes(SLOT, -60) }),
        facilities_booking_code_format_check: () => facility({ bookingCode: 'bhw1-7kq2' }),
        facilities_slot_minutes_check: () => facility({ slotMinutes: 20 }),
        facilities_max_slots_per_booking_check: () => facility({ maxSlotsPerBooking: 9 }),
        facilities_grace_minutes_check: () => facility({ graceMinutes: 121 }),
        facilities_fees_non_negative_check: () => facility({ noShowFeePaise: -1 }),
        facilities_operating_hours_check: () =>
            facility({ opensAt: time('18:00'), closesAt: time('06:00') }),
        facilities_slot_grid_check: () => facility({ closesAt: time('17:45') }),
        dock_doors_code_format_check: () =>
            prisma.dockDoor.create({
                data: { facilityId: yard.facilityId, code: 'd 01', doorType: 'DRY' },
            }),
        appointments_time_order_check: () => appointment({ minutes: -30 }),
        appointments_pallet_count_check: () => appointment({ palletCount: 0 }),
        appointment_events_payment_link_check: () =>
            prisma.appointmentEvent.create({
                data: { appointmentId, eventType: 'PAYMENT_CAPTURED' },
            }),
        ledger_entries_amount_positive_check: () =>
            prisma.ledgerEntry.create({
                data: {
                    eventId,
                    account: 'CARRIER_RECEIVABLE',
                    direction: 'DEBIT',
                    amountPaise: 0,
                },
            }),
        payments_anchor_check: () => payment({ appointmentId: null }),
        payments_amount_positive_check: () => payment({ amountPaise: 0 }),
        payments_capture_status_check: () => payment({ status: 'CAPTURED' }),
        payments_capture_fields_check: () =>
            payment({ status: 'CAPTURED', gatewayPaymentId: 'pay_P8kq2Xw', method: 'UPI' }),
    };

    it.each(Object.entries(violations))('rejects a row breaking %s as 422', async (name, write) => {
        const error = await failureOf(write());

        expect(readDatabaseError(error)).toMatchObject({
            sqlState: SqlState.CHECK_VIOLATION,
            constraint: name,
        });
        expect(mapDatabaseError(error)).toMatchObject({
            code: 'VALIDATION_FAILED',
            statusCode: 422,
            details: { constraint: name },
        });
    });
});
