import { AppointmentStatus } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { AppError } from '../../shared/app-error.js';
import { localDayBounds } from '../../shared/facility-time.js';
import { assertTenantAccess } from '../identity/auth.middleware.js';
import type { AccessClaims } from '../identity/token.service.js';
import type { BoardQuery, YardBoard } from './facilities.validation.js';

type BoardAppointment = YardBoard['yardQueue'][number];

interface BoardFacility {
    id: string;
    operatorOrgId: string;
    timezone: string;
    dbNow: Date;
}

interface BoardAppointmentRow {
    id: string;
    dockDoorId: string;
    carrierOrgId: string;
    carrierName: string;
    loadReference: string;
    palletCount: number;
    status: AppointmentStatus;
    isWalkIn: boolean;
    startsAt: Date;
    endsAt: Date;
    checkedInAt: Date | null;
    detentionStartsAt: Date | null;
}

const notFound = (): AppError => new AppError('NOT_FOUND', 'Resource not found', 404);

const loadBoardFacility = async (facilityId: string): Promise<BoardFacility | null> => {
    const rows = await prisma.$queryRaw<BoardFacility[]>`
        SELECT id, organization_id AS "operatorOrgId", timezone, now() AS "dbNow"
          FROM facilities
         WHERE id = ${facilityId}::uuid
    `;

    return rows[0] ?? null;
};

const loadDayAppointments = async (
    facilityId: string,
    start: Date,
    end: Date,
): Promise<BoardAppointmentRow[]> => {
    // Every booking touching the local day, any status, so the board also shows departures,
    // no-shows and cancellations. The detention clock is the later of check-in and slot start.
    return prisma.$queryRaw<BoardAppointmentRow[]>`
        SELECT a.id,
               a.dock_door_id AS "dockDoorId",
               a.carrier_org_id AS "carrierOrgId",
               c.name AS "carrierName",
               a.load_reference AS "loadReference",
               a.pallet_count AS "palletCount",
               a.status::text AS status,
               a.is_walk_in AS "isWalkIn",
               a.starts_at AS "startsAt",
               a.ends_at AS "endsAt",
               ci.occurred_at AS "checkedInAt",
               CASE WHEN ci.occurred_at IS NULL THEN NULL
                    ELSE greatest(ci.occurred_at, a.starts_at) + f.free_minutes * interval '1 minute'
               END AS "detentionStartsAt"
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
          JOIN organizations c ON c.id = a.carrier_org_id
          LEFT JOIN appointment_events ci
                 ON ci.appointment_id = a.id AND ci.event_type = 'CHECKED_IN'
         WHERE d.facility_id = ${facilityId}::uuid
           AND a.starts_at < ${end}::timestamptz
           AND a.ends_at > ${start}::timestamptz
         ORDER BY a.starts_at, a.id
    `;
};

const toBoardAppointment = (row: BoardAppointmentRow): BoardAppointment => {
    return {
        id: row.id,
        dockDoorId: row.dockDoorId,
        carrierOrgId: row.carrierOrgId,
        carrierName: row.carrierName,
        loadReference: row.loadReference,
        palletCount: row.palletCount,
        status: row.status,
        isWalkIn: row.isWalkIn,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
        checkedInAt: row.checkedInAt?.toISOString() ?? null,
        detentionStartsAt: row.detentionStartsAt?.toISOString() ?? null,
    };
};

/**
 * Live Yard Board snapshot for one facility-local date: every door (inactive ones too, so a
 * lane never disappears mid-shift) with its bookings, plus the checked-in trucks waiting for a
 * door, oldest check-in first. Operator staff of the facility and platform admins only.
 */
export const getYardBoard = async (
    auth: AccessClaims,
    facilityId: string,
    query: BoardQuery,
): Promise<YardBoard> => {
    const facility = await loadBoardFacility(facilityId);

    if (facility === null) {
        throw notFound();
    }

    assertTenantAccess(auth, [facility.operatorOrgId], 'read');

    const day = localDayBounds(query.date, facility.timezone);
    const doors = await prisma.dockDoor.findMany({
        where: { facilityId },
        orderBy: { id: 'asc' },
    });
    const rows = await loadDayAppointments(facilityId, day.start, day.end);

    const byDoor = new Map<string, BoardAppointment[]>();

    for (const row of rows) {
        const lane = byDoor.get(row.dockDoorId) ?? [];
        lane.push(toBoardAppointment(row));
        byDoor.set(row.dockDoorId, lane);
    }

    const yardQueue = rows
        .filter((row) => row.status === AppointmentStatus.CHECKED_IN)
        .sort((left, right) => Number(left.checkedInAt) - Number(right.checkedInAt))
        .map(toBoardAppointment);

    return {
        facilityId,
        date: query.date,
        timezone: facility.timezone,
        generatedAt: facility.dbNow.toISOString(),
        doors: doors.map((door) => ({
            id: door.id,
            code: door.code,
            doorType: door.doorType,
            isActive: door.isActive,
            appointments: byDoor.get(door.id) ?? [],
        })),
        yardQueue,
    };
};
