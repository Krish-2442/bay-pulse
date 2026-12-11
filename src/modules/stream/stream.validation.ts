import { z } from 'zod';

import { DoorType } from '../../generated/prisma/enums.js';
import { idSchema, localDateSchema, timestampSchema } from '../../http/openapi/common.openapi.js';
import { appointmentSchema } from '../appointments/appointments.validation.js';

export const STREAM_TICKET_TTL_SECONDS = 30;

// 32 random bytes in base64url: 43 characters, no padding.
const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const APPOINTMENT_CHANGE_TYPES = [
    'appointment.created',
    'appointment.status_changed',
    'appointment.rescheduled',
    'appointment.door_changed',
    'appointment.pallets_updated',
    'detention.started',
] as const;

export const streamTicketBodySchema = z
    .discriminatedUnion('channel', [
        z.strictObject({ channel: z.literal('yard'), facilityId: idSchema }),
        z.strictObject({ channel: z.literal('availability'), facilityId: idSchema }),
        z.strictObject({ channel: z.literal('org') }),
    ])
    .meta({
        id: 'StreamTicketRequest',
        description: 'yard: Live Yard Board · availability: slot grid · org: own organization',
    });

export const streamTicketSchema = z
    .strictObject({
        ticket: z.string().meta({
            description: 'Single use; pass it as `?ticket=` to the matching stream route',
            example: 'kQ3x9vZr8mT1aB7cD2eF4gH6jK8lM0nP5qR3sT1uV9w',
        }),
        expiresIn: z.int().meta({
            description: 'Seconds until an unused ticket expires',
            example: STREAM_TICKET_TTL_SECONDS,
        }),
    })
    .meta({ id: 'StreamTicket' });

export const streamQuerySchema = z.strictObject({
    ticket: z
        .string()
        .regex(TICKET_PATTERN, 'Expected the 43-character ticket from POST /api/v1/stream/ticket'),
});

// Built from the shape, not .extend(), so the Appointment component id is never inherited.
export const liveAppointmentSchema = z
    .strictObject({
        ...appointmentSchema.shape,
        checkedInAt: timestampSchema.nullable(),
        detentionStartsAt: timestampSchema.nullable().meta({
            description: 'Clock start + free minutes; null before check-in',
        }),
    })
    .meta({ id: 'LiveAppointment', description: 'Full current state, so a repeat is harmless' });

export const appointmentChangeEventSchema = z
    .strictObject({
        type: z.enum(APPOINTMENT_CHANGE_TYPES),
        appointment: liveAppointmentSchema,
    })
    .meta({ id: 'AppointmentChangeEvent' });

export const availabilityChangedEventSchema = z
    .strictObject({
        type: z.literal('availability.changed'),
        facilityId: idSchema,
        date: localDateSchema.nullable(),
        doorType: z.enum(DoorType).nullable(),
    })
    .meta({
        id: 'AvailabilityChangedEvent',
        description: 'Reload this grid; null date and doorType mean every grid of the facility',
    });

export const streamReadyEventSchema = z
    .strictObject({
        type: z.literal('ready'),
        channel: z.string().meta({ example: 'yard:019ad4c2-5e1a-7b3f-9c2d-4f8e6a1b2c3d' }),
    })
    .meta({
        id: 'StreamReadyEvent',
        description: 'First frame, sent once the server is subscribed: load the snapshot now',
    });

export const streamEventSchema = z
    .union([appointmentChangeEventSchema, availabilityChangedEventSchema, streamReadyEventSchema])
    .meta({
        id: 'StreamEvent',
        description:
            'The JSON in each frame `data:` line. The frame `event:` line repeats `type`, so a ' +
            'browser can listen per type with EventSource.addEventListener.',
    });

export type StreamTicketBody = z.infer<typeof streamTicketBodySchema>;
export type StreamTicket = z.infer<typeof streamTicketSchema>;
export type StreamQuery = z.infer<typeof streamQuerySchema>;
export type LiveAppointment = z.infer<typeof liveAppointmentSchema>;
export type AppointmentChangeType = (typeof APPOINTMENT_CHANGE_TYPES)[number];
export type StreamEvent = z.infer<typeof streamEventSchema>;
