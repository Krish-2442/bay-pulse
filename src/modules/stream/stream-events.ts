import type { DoorType } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { publishEvent } from '../../infra/redis/pubsub.js';
import { createLogger } from '../../shared/logger.js';
import { findAppointmentRow, toAppointment } from '../appointments/appointments.service.js';
import { queueAppointmentWebhooks } from '../billing/webhooks.service.js';
import type { AppointmentChangeType, LiveAppointment, StreamEvent } from './stream.validation.js';

interface LiveTiming {
    checkedInAt: Date | null;
    detentionStartsAt: Date | null;
}

const logger = createLogger('stream-events');

export const yardChannel = (facilityId: string): string => `yard:${facilityId}`;

export const availabilityChannel = (facilityId: string): string => `availability:${facilityId}`;

export const orgChannel = (orgId: string): string => `org:${orgId}`;

const publishStreamEvent = (channel: string, event: StreamEvent): Promise<void> => {
    return publishEvent(channel, event);
};

const loadLiveTiming = async (appointmentId: string): Promise<LiveTiming | null> => {
    // Same detention expression as the board snapshot, so an event never disagrees with it.
    const rows = await prisma.$queryRaw<LiveTiming[]>`
        SELECT ci.occurred_at AS "checkedInAt",
               CASE WHEN ci.occurred_at IS NULL THEN NULL
                    ELSE greatest(ci.occurred_at, a.starts_at) + f.free_minutes * interval '1 minute'
               END AS "detentionStartsAt"
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
          LEFT JOIN appointment_events ci
                 ON ci.appointment_id = a.id AND ci.event_type = 'CHECKED_IN'
         WHERE a.id = ${appointmentId}::uuid
    `;

    return rows[0] ?? null;
};

/** The appointment as it is right now: everything a board tile or a carrier's list shows. */
export const loadLiveAppointment = async (
    appointmentId: string,
): Promise<LiveAppointment | null> => {
    const row = await findAppointmentRow(prisma, appointmentId);
    const timing = await loadLiveTiming(appointmentId);

    if (row === null || timing === null) {
        return null;
    }

    return {
        ...toAppointment(row),
        checkedInAt: timing.checkedInAt?.toISOString() ?? null,
        detentionStartsAt: timing.detentionStartsAt?.toISOString() ?? null,
    };
};

/**
 * Call after COMMIT and after the cache deletes. Yard staff follow the facility channel and the
 * carrier follows its own organization channel; both get the full current state. Never throws:
 * the change already committed, and a missed event heals on the client's next snapshot.
 */
export const announceAppointmentChange = async (
    type: AppointmentChangeType,
    appointmentId: string,
): Promise<void> => {
    let appointment: LiveAppointment | null;

    try {
        appointment = await loadLiveAppointment(appointmentId);
    } catch (error) {
        logger.warn({ err: error, appointmentId, type }, 'Live event skipped: state not loaded');
        return;
    }

    if (appointment === null) {
        return;
    }

    const event: StreamEvent = { type, appointment };

    await publishStreamEvent(yardChannel(appointment.facilityId), event);
    await publishStreamEvent(orgChannel(appointment.carrierOrgId), event);

    // Same post-commit moment as the live event; the queueing call never throws either.
    await queueAppointmentWebhooks(type, appointmentId);
};

/** One event per facility-local date whose grid a booking change made stale. */
export const announceAvailabilityDays = async (
    facilityId: string,
    dates: string[],
    doorType: DoorType,
): Promise<void> => {
    for (const date of new Set(dates)) {
        await publishStreamEvent(availabilityChannel(facilityId), {
            type: 'availability.changed',
            facilityId,
            date,
            doorType,
        });
    }
};

/** Opening hours or doors changed: every grid of the facility is stale. */
export const announceAvailabilityReset = async (facilityId: string): Promise<void> => {
    await publishStreamEvent(availabilityChannel(facilityId), {
        type: 'availability.changed',
        facilityId,
        date: null,
        doorType: null,
    });
};
