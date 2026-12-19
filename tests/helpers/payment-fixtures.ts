import type { Express } from 'express';
import request from 'supertest';

import { AppointmentEventType, AppointmentStatus } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { withTx } from '../../src/infra/db/tx.js';
import type { SignedWebhook } from '../../src/infra/payment/webhook-simulator.js';
import { departureJournal, postJournal } from '../../src/modules/ledger/journals.js';
import { sumPairBalance } from '../../src/modules/ledger/ledger.service.js';
import { newId } from '../../src/shared/ids.js';
import {
    dryDoor,
    newIdempotencyKey,
    slotAt,
    type BookingYard,
    type Member,
} from './booking-fixtures.js';

export const WEBHOOK_PATH = '/api/v1/webhooks/razorpay';

/** A completed appointment from yesterday whose lumper charge adds `amountPaise` to the balance. */
export const seedCharge = async (
    yard: BookingYard,
    amountPaise: number,
    loadReference = 'PO-PAY',
): Promise<string> => {
    const startsAt = new Date(slotAt(yard.timezone, -1, '10:00'));
    const appointment = await prisma.appointment.create({
        data: {
            dockDoorId: dryDoor(yard, 0),
            carrierOrgId: yard.carrierId,
            startsAt,
            endsAt: new Date(startsAt.getTime() + 30 * 60_000),
            palletCount: 10,
            loadReference,
            status: AppointmentStatus.COMPLETED,
        },
    });

    // Event and lines in one transaction: the balance trigger checks the journal at COMMIT.
    await withTx(async (tx) => {
        const event = await tx.appointmentEvent.create({
            data: {
                id: newId(),
                appointmentId: appointment.id,
                eventType: AppointmentEventType.COMPLETED,
                actorUserId: yard.clerk.userId,
            },
            select: { id: true },
        });
        await postJournal(tx, event.id, departureJournal(amountPaise, 0));
    });

    return appointment.id;
};

export const pairBalance = (yard: BookingYard): Promise<number> => {
    return sumPairBalance(prisma, yard.operatorId, yard.carrierId);
};

export const postCheckout = (
    app: Express,
    member: Member,
    operatorOrgId: string,
    key: string = newIdempotencyKey(),
) => {
    return request(app)
        .post('/api/v1/payments/checkout')
        .set('Authorization', member.bearer)
        .set('Idempotency-Key', key)
        .send({ operatorOrgId });
};

/** Sends the exact signed bytes, so calling it twice with one webhook is a true replay. */
export const sendWebhook = (app: Express, webhook: SignedWebhook) => {
    return request(app)
        .post(WEBHOOK_PATH)
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', webhook.signature)
        .send(webhook.body);
};

export interface CaptureCounts {
    events: number;
    lines: number;
}

/** PAYMENT_CAPTURED events and their ledger lines for one payment: a capture is 1 and 2. */
export const captureCounts = async (paymentId: string): Promise<CaptureCounts> => {
    const events = await prisma.appointmentEvent.count({
        where: { paymentId, eventType: AppointmentEventType.PAYMENT_CAPTURED },
    });
    const lines = await prisma.ledgerEntry.count({ where: { event: { paymentId } } });

    return { events, lines };
};
