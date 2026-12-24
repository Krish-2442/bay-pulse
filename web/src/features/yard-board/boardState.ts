import type { components } from '../../lib/apiSchema';
import type { LiveAppointment } from '../../lib/useEventStream';
import { clockToMinutes, localDateOf, localMinutesOf, MINUTES_PER_DAY } from './facilityTime';

type Schemas = components['schemas'];

export type Facility = Schemas['Facility'];
export type YardBoard = Schemas['YardBoard'];
export type BoardDoor = Schemas['BoardDoor'];
export type BoardAppointment = Schemas['BoardAppointment'];

export interface MinuteSpan {
    start: number;
    end: number;
}

// Only these two statuses mean a truck is physically on site, so only they can run detention
const ON_SITE_STATUSES: readonly BoardAppointment['status'][] = ['CHECKED_IN', 'AT_DOOR'];

export function toBoardAppointment(live: LiveAppointment): BoardAppointment {
    return {
        id: live.id,
        dockDoorId: live.dockDoorId,
        carrierOrgId: live.carrierOrgId,
        carrierName: live.carrierName,
        loadReference: live.loadReference,
        palletCount: live.palletCount,
        status: live.status,
        isWalkIn: live.isWalkIn,
        startsAt: live.startsAt,
        endsAt: live.endsAt,
        checkedInAt: live.checkedInAt,
        detentionStartsAt: live.detentionStartsAt,
    };
}

/** Wall-clock minutes the booking covers on the board's local day (0..1440). */
export function spanOnDay(
    appointment: BoardAppointment,
    date: string,
    timeZone: string,
): MinuteSpan {
    const start =
        localDateOf(appointment.startsAt, timeZone) < date
            ? 0
            : localMinutesOf(appointment.startsAt, timeZone);
    const end =
        localDateOf(appointment.endsAt, timeZone) > date
            ? MINUTES_PER_DAY
            : localMinutesOf(appointment.endsAt, timeZone);

    return { start, end };
}

function touchesDay(appointment: BoardAppointment, date: string, timeZone: string): boolean {
    const startDate = localDateOf(appointment.startsAt, timeZone);
    // endsAt is exclusive: a booking ending exactly at midnight does not touch the next day
    const lastDate = localDateOf(Date.parse(appointment.endsAt) - 1, timeZone);

    return startDate <= date && lastDate >= date;
}

function byStart(a: BoardAppointment, b: BoardAppointment): number {
    return Date.parse(a.startsAt) - Date.parse(b.startsAt);
}

function byCheckIn(a: BoardAppointment, b: BoardAppointment): number {
    const aTime = Date.parse(a.checkedInAt ?? a.startsAt);
    const bTime = Date.parse(b.checkedInAt ?? b.startsAt);

    return aTime - bTime;
}

/**
 * Applies one live event to the cached snapshot. The event carries the appointment's full current
 * state, so the old copy is removed everywhere and the new one placed where it now belongs; a
 * duplicate or late repeat of the same event produces the same board.
 */
export function applyLiveAppointment(board: YardBoard, live: LiveAppointment): YardBoard {
    if (live.facilityId !== board.facilityId) {
        return board;
    }

    const appointment = toBoardAppointment(live);
    const isOnThisDay = touchesDay(appointment, board.date, board.timezone);

    const doors = board.doors.map((door) => {
        const others = door.appointments.filter((item) => item.id !== appointment.id);

        if (door.id === appointment.dockDoorId && isOnThisDay) {
            return { ...door, appointments: [...others, appointment].sort(byStart) };
        }

        if (others.length === door.appointments.length) {
            return door;
        }

        return { ...door, appointments: others };
    });

    const yardQueue = board.yardQueue.filter((item) => item.id !== appointment.id);

    // The channel carries every day of the facility; the snapshot queue lists only this day's trucks
    if (appointment.status === 'CHECKED_IN' && isOnThisDay) {
        yardQueue.push(appointment);
        yardQueue.sort(byCheckIn);
    }

    return { ...board, doors, yardQueue };
}

export function isDelayed(appointment: BoardAppointment, nowMs: number): boolean {
    if (!ON_SITE_STATUSES.includes(appointment.status) || appointment.detentionStartsAt === null) {
        return false;
    }

    return Date.parse(appointment.detentionStartsAt) <= nowMs;
}

/**
 * The hour axis: the facility's opening hours, widened to whole hours and to any booking that
 * falls outside them. The board snapshot carries no opening hours, so they come from the facility.
 */
export function buildAxis(facility: Facility | null, board: YardBoard): MinuteSpan {
    let start = facility === null ? MINUTES_PER_DAY : clockToMinutes(facility.opensAt);
    let end = facility === null ? 0 : clockToMinutes(facility.closesAt);

    for (const door of board.doors) {
        for (const appointment of door.appointments) {
            const span = spanOnDay(appointment, board.date, board.timezone);
            start = Math.min(start, span.start);
            end = Math.max(end, span.end);
        }
    }

    // No facility hours and no bookings: show the whole day
    if (end <= start) {
        return { start: 0, end: MINUTES_PER_DAY };
    }

    return { start: Math.floor(start / 60) * 60, end: Math.ceil(end / 60) * 60 };
}

export function findAppointment(board: YardBoard, id: string): BoardAppointment | null {
    for (const door of board.doors) {
        const match = door.appointments.find((appointment) => appointment.id === id);

        if (match !== undefined) {
            return match;
        }
    }

    return board.yardQueue.find((appointment) => appointment.id === id) ?? null;
}

export function doorById(board: YardBoard, id: string): BoardDoor | null {
    return board.doors.find((door) => door.id === id) ?? null;
}
