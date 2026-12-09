import type { Request } from 'express';

import { Prisma } from '../../generated/prisma/client.js';
import {
    OrgStatus,
    OrgType,
    UserRole,
    type AppointmentStatus,
    type DoorType,
} from '../../generated/prisma/enums.js';
import { idSchema } from '../../http/openapi/common.openapi.js';
import { prisma } from '../../infra/db/prisma-client.js';
import type { Tx } from '../../infra/db/tx.js';
import { AppError } from '../../shared/app-error.js';
import type { OperatorOrgResolver } from '../billing/entitlements.middleware.js';
import { assertTenantAccess, type AccessMode } from '../identity/auth.middleware.js';
import type { AccessClaims } from '../identity/token.service.js';
import type {
    Appointment,
    AppointmentEvent,
    AppointmentEventPage,
    AppointmentPage,
    CarrierList,
    CarrierSearchQuery,
    ListAppointmentsQuery,
} from './appointments.validation.js';

/** One appointment with the names the API returns, plus the operator that owns its facility. */
export interface AppointmentRow {
    id: string;
    facilityId: string;
    facilityName: string;
    timezone: string;
    operatorOrgId: string;
    dockDoorId: string;
    doorCode: string;
    doorType: DoorType;
    carrierOrgId: string;
    carrierName: string;
    startsAt: Date;
    endsAt: Date;
    palletCount: number;
    loadReference: string;
    status: AppointmentStatus;
    isWalkIn: boolean;
}

export interface PageQuery {
    limit: number;
    cursor?: string;
}

const CARRIER_SEARCH_LIMIT = 20;

// Facility, operator and carrier are derived through joins (3NF): appointments store only the door.
const APPOINTMENT_SELECT = Prisma.sql`
    SELECT a.id,
           d.facility_id AS "facilityId",
           f.name AS "facilityName",
           f.timezone,
           f.organization_id AS "operatorOrgId",
           a.dock_door_id AS "dockDoorId",
           d.code AS "doorCode",
           d.door_type::text AS "doorType",
           a.carrier_org_id AS "carrierOrgId",
           c.name AS "carrierName",
           a.starts_at AS "startsAt",
           a.ends_at AS "endsAt",
           a.pallet_count AS "palletCount",
           a.load_reference AS "loadReference",
           a.status::text AS status,
           a.is_walk_in AS "isWalkIn"
      FROM appointments a
      JOIN dock_doors d ON d.id = a.dock_door_id
      JOIN facilities f ON f.id = d.facility_id
      JOIN organizations c ON c.id = a.carrier_org_id
`;

const notFound = (): AppError => new AppError('NOT_FOUND', 'Resource not found', 404);

export const toAppointment = (row: AppointmentRow): Appointment => {
    return {
        id: row.id,
        facilityId: row.facilityId,
        facilityName: row.facilityName,
        timezone: row.timezone,
        dockDoorId: row.dockDoorId,
        doorCode: row.doorCode,
        doorType: row.doorType,
        carrierOrgId: row.carrierOrgId,
        carrierName: row.carrierName,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
        palletCount: row.palletCount,
        loadReference: row.loadReference,
        status: row.status,
        isWalkIn: row.isWalkIn,
    };
};

export const findAppointmentRow = async (
    client: Tx,
    id: string,
): Promise<AppointmentRow | null> => {
    const rows = await client.$queryRaw<AppointmentRow[]>`
        ${APPOINTMENT_SELECT}
         WHERE a.id = ${id}::uuid
    `;

    return rows[0] ?? null;
};

/** Exactly two tenants own an appointment: its carrier and the operator of its facility. */
export const assertAppointmentAccess = (
    auth: AccessClaims,
    row: AppointmentRow,
    mode: AccessMode,
): void => {
    assertTenantAccess(auth, [row.carrierOrgId, row.operatorOrgId], mode);
};

/**
 * Rate-limit resolver for /appointments/:id routes. The limiter runs before validate(), so the raw
 * path segment is parsed here; a malformed or unknown id answers 404 before any counter is spent.
 */
export const resolveAppointmentOperator: OperatorOrgResolver = async (req: Request) => {
    const parsed = idSchema.safeParse(req.params.id);

    if (!parsed.success) {
        throw notFound();
    }

    const appointment = await prisma.appointment.findUnique({
        where: { id: parsed.data },
        select: { dockDoor: { select: { facility: { select: { organizationId: true } } } } },
    });

    if (appointment === null) {
        throw notFound();
    }

    return appointment.dockDoor.facility.organizationId;
};

export const getAppointment = async (auth: AccessClaims, id: string): Promise<Appointment> => {
    const row = await findAppointmentRow(prisma, id);

    if (row === null) {
        throw notFound();
    }

    assertAppointmentAccess(auth, row, 'read');

    return toAppointment(row);
};

/** Newest first by id (UUIDv7 = creation order); `from`/`to` are each facility's local dates. */
export const listAppointments = async (
    auth: AccessClaims,
    query: ListAppointmentsQuery,
): Promise<AppointmentPage> => {
    const isPlatformAdmin = auth.role === UserRole.PLATFORM_ADMIN;

    if (!isPlatformAdmin && auth.orgId === null) {
        return { items: [], nextCursor: null };
    }

    // Null means "no filter": platform admins read every tenant, everyone else their own rows.
    const viewerOrgId = isPlatformAdmin ? null : auth.orgId;
    const facilityId = query.facilityId ?? null;
    const status = query.status ?? null;
    const from = query.from ?? null;
    const to = query.to ?? null;
    const cursor = query.cursor ?? null;

    const rows = await prisma.$queryRaw<AppointmentRow[]>`
        ${APPOINTMENT_SELECT}
         WHERE (${viewerOrgId}::uuid IS NULL
                OR a.carrier_org_id = ${viewerOrgId}::uuid
                OR f.organization_id = ${viewerOrgId}::uuid)
           AND (${facilityId}::uuid IS NULL OR d.facility_id = ${facilityId}::uuid)
           AND (${status}::appointment_status IS NULL OR a.status = ${status}::appointment_status)
           AND (${from}::date IS NULL OR (a.starts_at AT TIME ZONE f.timezone)::date >= ${from}::date)
           AND (${to}::date IS NULL OR (a.starts_at AT TIME ZONE f.timezone)::date <= ${to}::date)
           AND (${cursor}::uuid IS NULL OR a.id < ${cursor}::uuid)
         ORDER BY a.id DESC
         LIMIT ${query.limit + 1}::int
    `;

    // One extra row reveals whether another page exists without a COUNT query.
    const page = rows.slice(0, query.limit);
    const lastRow = page.at(-1);
    const hasMore = rows.length > query.limit;

    return {
        items: page.map(toAppointment),
        nextCursor: hasMore && lastRow !== undefined ? lastRow.id : null,
    };
};

const toEventDetails = (value: unknown): Record<string, unknown> | null => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }

    return value as Record<string, unknown>;
};

/** Audit trail, oldest first. */
export const listAppointmentEvents = async (
    auth: AccessClaims,
    id: string,
    page: PageQuery,
): Promise<AppointmentEventPage> => {
    const row = await findAppointmentRow(prisma, id);

    if (row === null) {
        throw notFound();
    }

    assertAppointmentAccess(auth, row, 'read');

    const events = await prisma.appointmentEvent.findMany({
        where: {
            appointmentId: id,
            id: page.cursor === undefined ? undefined : { gt: page.cursor },
        },
        orderBy: { id: 'asc' },
        take: page.limit + 1,
    });

    const items: AppointmentEvent[] = events.slice(0, page.limit).map((event) => ({
        id: event.id,
        eventType: event.eventType,
        occurredAt: event.occurredAt.toISOString(),
        actorUserId: event.actorUserId,
        paymentId: event.paymentId,
        details: toEventDetails(event.details),
    }));
    const lastItem = items.at(-1);
    const hasMore = events.length > page.limit;

    return { items, nextCursor: hasMore && lastItem !== undefined ? lastItem.id : null };
};

/** Walk-in helper for the gate: active carriers whose name contains the text, A to Z. */
export const searchCarriers = async (query: CarrierSearchQuery): Promise<CarrierList> => {
    const carriers = await prisma.organization.findMany({
        where: {
            type: OrgType.CARRIER,
            status: OrgStatus.ACTIVE,
            name: { contains: query.q, mode: 'insensitive' },
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: CARRIER_SEARCH_LIMIT,
        select: { id: true, name: true },
    });

    return { items: carriers };
};
