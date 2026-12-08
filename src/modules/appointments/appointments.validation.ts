import { z } from 'zod';

import { AppointmentEventType, AppointmentStatus, DoorType } from '../../generated/prisma/enums.js';
import {
    dateRangeRule,
    idSchema,
    isOrderedRange,
    localDateSchema,
    pageOf,
    pageQuerySchema,
    timestampSchema,
} from '../../http/openapi/common.openapi.js';

// Printable ASCII only: load references end up in PDFs, emails and CSV exports.
const LOAD_REFERENCE_PATTERN = /^[\x20-\x7E]+$/;

// Mirrors appointments_pallet_count_check.
export const palletCountSchema = z.int().min(1).max(99).meta({ example: 18 });

// At least one slot keeps ends_at after starts_at (appointments_time_order_check); 8 is the
// highest max_slots_per_booking a facility can set. The facility's own limit is checked later.
export const slotCountSchema = z
    .int()
    .min(1)
    .max(8)
    .meta({ description: 'Consecutive slots to reserve; the server computes endsAt', example: 2 });

export const loadReferenceSchema = z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(LOAD_REFERENCE_PATTERN, 'Use printable characters only')
    .meta({ description: 'Shipper load or PO number', example: 'PO-48213' });

const auditReasonSchema = z.string().trim().min(3).max(200);

export const appointmentParamsSchema = z.strictObject({
    id: idSchema,
});

export const createAppointmentBodySchema = z
    .strictObject({
        startsAt: timestampSchema.meta({ description: 'A slot start from the availability grid' }),
        doorType: z.enum(DoorType),
        slotCount: slotCountSchema,
        palletCount: palletCountSchema,
        loadReference: loadReferenceSchema,
    })
    .meta({ id: 'CreateAppointmentRequest' });

export const createWalkInBodySchema = z
    .strictObject({
        carrierOrgId: idSchema,
        doorType: z.enum(DoorType),
        slotCount: slotCountSchema,
        palletCount: palletCountSchema,
        loadReference: loadReferenceSchema,
    })
    .meta({ id: 'CreateWalkInRequest' });

export const rescheduleBodySchema = z
    .strictObject({
        startsAt: timestampSchema,
        slotCount: slotCountSchema,
    })
    .meta({ id: 'RescheduleAppointmentRequest' });

export const cancelBodySchema = z
    .strictObject({
        reason: auditReasonSchema.optional(),
    })
    .meta({ id: 'CancelAppointmentRequest' });

export const moveBodySchema = z
    .strictObject({
        dockDoorId: idSchema,
    })
    .meta({ id: 'MoveAppointmentRequest' });

export const updatePalletsBodySchema = z
    .strictObject({
        palletCount: palletCountSchema,
    })
    .meta({ id: 'UpdatePalletsRequest' });

export const waiveFeeBodySchema = z
    .strictObject({
        reason: auditReasonSchema,
    })
    .meta({ id: 'WaiveFeeRequest' });

export const listAppointmentsQuerySchema = pageQuerySchema
    .extend({
        facilityId: idSchema.optional(),
        status: z.enum(AppointmentStatus).optional(),
        from: localDateSchema.optional(),
        to: localDateSchema.optional(),
    })
    .refine(isOrderedRange, dateRangeRule);

export const carrierSearchQuerySchema = z.strictObject({
    q: z.string().trim().min(3).max(120).meta({ description: 'Carrier name contains' }),
});

export const appointmentSchema = z
    .strictObject({
        id: idSchema,
        facilityId: idSchema,
        facilityName: z.string(),
        timezone: z.string(),
        dockDoorId: idSchema,
        doorCode: z.string(),
        doorType: z.enum(DoorType),
        carrierOrgId: idSchema,
        carrierName: z.string(),
        startsAt: timestampSchema,
        endsAt: timestampSchema,
        palletCount: z.int(),
        loadReference: z.string(),
        status: z.enum(AppointmentStatus),
        isWalkIn: z.boolean(),
    })
    .meta({ id: 'Appointment' });

export const appointmentPageSchema = pageOf(appointmentSchema).meta({ id: 'AppointmentPage' });

export const appointmentEventSchema = z
    .strictObject({
        id: idSchema,
        eventType: z.enum(AppointmentEventType),
        occurredAt: timestampSchema,
        actorUserId: idSchema.nullable().meta({ description: 'Null when a system timer acted' }),
        paymentId: idSchema.nullable(),
        details: z.record(z.string(), z.unknown()).nullable().meta({ description: 'Audit text' }),
    })
    .meta({ id: 'AppointmentEvent' });

export const appointmentEventPageSchema = pageOf(appointmentEventSchema).meta({
    id: 'AppointmentEventPage',
});

export const departureSchema = z
    .strictObject({
        appointment: appointmentSchema,
        dwellMinutes: z.int().min(0),
        detentionBlocks: z.int().min(0),
        detentionPaise: z.int().min(0),
        lumperPaise: z.int().min(0),
    })
    .meta({ id: 'Departure', description: 'Charges posted in the completion journal' });

export const gatePassReadySchema = z
    .strictObject({
        url: z.url().meta({ description: 'Presigned PDF download link' }),
        expiresIn: z.int().meta({ description: 'Seconds the link stays valid', example: 900 }),
    })
    .meta({ id: 'GatePassReady' });

export const gatePassPendingSchema = z
    .strictObject({
        status: z.literal('GENERATING'),
    })
    .meta({ id: 'GatePassPending' });

export const carrierSummarySchema = z
    .strictObject({
        id: idSchema,
        name: z.string(),
    })
    .meta({ id: 'CarrierSummary' });

export const carrierListSchema = z
    .strictObject({
        items: z.array(carrierSummarySchema),
    })
    .meta({ id: 'CarrierList' });

export type AppointmentParams = z.infer<typeof appointmentParamsSchema>;
export type CreateAppointmentBody = z.infer<typeof createAppointmentBodySchema>;
export type CreateWalkInBody = z.infer<typeof createWalkInBodySchema>;
export type RescheduleBody = z.infer<typeof rescheduleBodySchema>;
export type CancelBody = z.infer<typeof cancelBodySchema>;
export type MoveBody = z.infer<typeof moveBodySchema>;
export type UpdatePalletsBody = z.infer<typeof updatePalletsBodySchema>;
export type WaiveFeeBody = z.infer<typeof waiveFeeBodySchema>;
export type ListAppointmentsQuery = z.infer<typeof listAppointmentsQuerySchema>;
export type CarrierSearchQuery = z.infer<typeof carrierSearchQuerySchema>;
export type Appointment = z.infer<typeof appointmentSchema>;
export type AppointmentPage = z.infer<typeof appointmentPageSchema>;
export type AppointmentEvent = z.infer<typeof appointmentEventSchema>;
export type AppointmentEventPage = z.infer<typeof appointmentEventPageSchema>;
export type Departure = z.infer<typeof departureSchema>;
export type GatePassReady = z.infer<typeof gatePassReadySchema>;
export type GatePassPending = z.infer<typeof gatePassPendingSchema>;
export type CarrierList = z.infer<typeof carrierListSchema>;
