import { describe, expect, it } from 'vitest';

import type { YardBoard } from '../../src/modules/facilities/facilities.validation.js';
import type { LiveAppointment } from '../../src/modules/stream/stream.validation.js';

interface BoardStateModule {
    applyLiveAppointment: (board: YardBoard, live: LiveAppointment) => YardBoard;
}

// Kept in a variable so the backend typecheck does not follow it into the web package, which has
// its own compiler settings. The types above come from the API contract both sides share.
const BOARD_STATE = '../../web/src/features/yard-board/boardState.ts';
const { applyLiveAppointment } = (await import(BOARD_STATE)) as BoardStateModule;

const TODAY = '2026-12-03';
const DOOR = 'door-1';

const liveTruck = (changes: Partial<LiveAppointment> = {}): LiveAppointment => {
    return {
        id: 'truck-1',
        facilityId: 'facility-1',
        facilityName: 'Bhiwandi DC-1',
        timezone: 'Asia/Kolkata',
        dockDoorId: DOOR,
        doorCode: 'D01',
        doorType: 'DRY',
        carrierOrgId: 'carrier-1',
        carrierName: 'Sahyadri Logistics',
        // 14:30 to 15:00 in Bhiwandi.
        startsAt: '2026-12-03T09:00:00.000Z',
        endsAt: '2026-12-03T09:30:00.000Z',
        palletCount: 4,
        loadReference: 'LR-88213',
        status: 'CHECKED_IN',
        isWalkIn: false,
        checkedInAt: '2026-12-03T08:50:00.000Z',
        detentionStartsAt: '2026-12-03T11:00:00.000Z',
        ...changes,
    };
};

const emptyBoard: YardBoard = {
    facilityId: 'facility-1',
    date: TODAY,
    timezone: 'Asia/Kolkata',
    generatedAt: '2026-12-03T08:00:00.000Z',
    doors: [{ id: DOOR, code: 'D01', doorType: 'DRY', isActive: true, appointments: [] }],
    yardQueue: [],
};

const laneIds = (board: YardBoard): string[] => {
    return board.doors.flatMap((door) => door.appointments.map((item) => item.id));
};

const queueIds = (board: YardBoard): string[] => board.yardQueue.map((item) => item.id);

describe('live events on an open yard board', () => {
    it('adds a check-in for the board date, queued by check-in time', () => {
        const later = liveTruck({ id: 'truck-2', checkedInAt: '2026-12-03T08:55:00.000Z' });

        const board = applyLiveAppointment(applyLiveAppointment(emptyBoard, later), liveTruck());

        expect(queueIds(board)).toEqual(['truck-1', 'truck-2']);
        expect(laneIds(board)).toHaveLength(2);
    });

    it('ignores a check-in for another facility-local date', () => {
        // Still 3 December in UTC, but already 00:30 on 4 December in Bhiwandi.
        const nextDay = liveTruck({
            startsAt: '2026-12-03T19:00:00.000Z',
            endsAt: '2026-12-03T19:30:00.000Z',
        });

        expect(applyLiveAppointment(emptyBoard, nextDay)).toEqual(emptyBoard);
    });

    it('takes a truck off the board when its booking moves to another date', () => {
        const booked = liveTruck({ status: 'CONFIRMED', checkedInAt: null });
        const board = applyLiveAppointment(emptyBoard, booked);
        const moved = liveTruck({
            status: 'CONFIRMED',
            checkedInAt: null,
            startsAt: '2026-12-04T09:00:00.000Z',
            endsAt: '2026-12-04T09:30:00.000Z',
        });

        expect(laneIds(board)).toEqual(['truck-1']);
        expect(applyLiveAppointment(board, moved)).toEqual(emptyBoard);
    });

    it('keeps the lane but leaves the queue once the truck is at its door', () => {
        const waiting = applyLiveAppointment(emptyBoard, liveTruck());
        const docked = applyLiveAppointment(waiting, liveTruck({ status: 'AT_DOOR' }));

        expect(queueIds(waiting)).toEqual(['truck-1']);
        expect(queueIds(docked)).toEqual([]);
        expect(docked.doors[0]?.appointments[0]?.status).toBe('AT_DOOR');
    });
});
