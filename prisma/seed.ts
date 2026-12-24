import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { v7 as uuidv7 } from 'uuid';

import { env } from '../src/config/env.js';
import type { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import type {
    AppointmentEventType,
    AppointmentStatus,
    DoorType,
    LedgerAccount,
    PaymentMethod,
} from '../src/generated/prisma/enums.js';
import { closeDatabase, prisma } from '../src/infra/db/prisma-client.js';
import { createLogger } from '../src/shared/logger.js';
import { hashPassword } from '../src/shared/password.js';

export const SEED_BOOKING_CODE = 'BHW1-7KQ2';
export const DEMO_PASSWORD = 'BayPulse#2026';

// argon2id (m=19456 KiB, t=2, p=1) of DEMO_PASSWORD. Precomputed so seeding spends no CPU on
// hashing and every run writes identical rows; login verifies it like any other stored hash.
const DEMO_PASSWORD_HASH =
    '$argon2id$v=19$m=19456,t=2,p=1$nQ8MWTvXIIHr3Db5SSiMeQ$p7KlX8yZUIFN6n2eSRT28Pd2+34SaEEI/7kRpxMS7CQ';

const MIN_ADMIN_PASSWORD_LENGTH = 12;
const MAX_ADMIN_PASSWORD_LENGTH = 128;
// "postgres" is the Compose service name, for a seed run from inside a container.
const LOCAL_DATABASE_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'postgres']);

const HISTORY_DAYS = 30;
const FUTURE_DAYS = 6;
const PRO_PLAN_PAISE = 299_900;
const PRO_PERIOD_MINUTES = 30 * 24 * 60;
const RNG_SEED = 0x5eedb4e1;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
// Asia/Kolkata has no daylight saving time, so a fixed +05:30 offset is exact for this facility.
const KOLKATA_OFFSET_MS = 330 * MINUTE_MS;

const FACILITY = {
    name: 'Bhiwandi DC-1',
    timezone: 'Asia/Kolkata',
    opensMinute: 6 * 60,
    closesMinute: 22 * 60,
    slotMinutes: 30,
    maxSlotsPerBooking: 4,
    graceMinutes: 15,
    freeMinutes: 120,
    lateCancelWindowMinutes: 240,
    maxDailyAppointments: 120,
    detentionBlockPaise: 50_000,
    lumperPalletPaise: 2_500,
    noShowFeePaise: 150_000,
    lateCancelFeePaise: 75_000,
} as const;

const DETENTION_BLOCK_MINUTES = 15;
const SLOTS_PER_DAY = (FACILITY.closesMinute - FACILITY.opensMinute) / FACILITY.slotMinutes;
const SLOT_COUNTS = [1, 1, 2, 2, 3] as const;

const DOORS: readonly { code: string; doorType: DoorType }[] = [
    ...['D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08'].map((code) => ({
        code,
        doorType: 'DRY' as const,
    })),
    ...['R01', 'R02', 'R03', 'R04'].map((code) => ({ code, doorType: 'REEFER' as const })),
];

type CarrierKey = 'deccan' | 'konkan' | 'ghats';

interface SettlementSchedule {
    dayOffset: number;
    minuteOfDay: number;
    method: PaymentMethod;
}

interface CarrierProfile {
    key: CarrierKey;
    name: string;
    dispatcherName: string;
    dispatcherEmail: string;
    settlements: readonly SettlementSchedule[];
    expiredCheckoutDayOffset?: number;
}

// Deccan settles weekly, Konkan twice, Western Ghats never pays and leaves one abandoned checkout.
const CARRIERS: readonly CarrierProfile[] = [
    {
        key: 'deccan',
        name: 'Deccan Freight Lines',
        dispatcherName: 'Imran Shaikh',
        dispatcherEmail: 'dispatch@deccanfreight.test',
        settlements: [-23, -16, -9, -2].map((dayOffset) => ({
            dayOffset,
            minuteOfDay: 11 * 60,
            method: 'UPI' as const,
        })),
    },
    {
        key: 'konkan',
        name: 'Konkan Roadways',
        dispatcherName: 'Sneha Naik',
        dispatcherEmail: 'bookings@konkanroadways.test',
        settlements: [
            { dayOffset: -19, minuteOfDay: 16 * 60 + 30, method: 'CARD' },
            { dayOffset: -5, minuteOfDay: 16 * 60 + 30, method: 'UPI' },
        ],
    },
    {
        key: 'ghats',
        name: 'Western Ghats Cold Chain',
        dispatcherName: 'Arjun Menon',
        dispatcherEmail: 'ops@ghatscoldchain.test',
        settlements: [],
        expiredCheckoutDayOffset: -4,
    },
];

const DRY_CARRIER_MIX: readonly CarrierKey[] = [
    'deccan',
    'deccan',
    'deccan',
    'konkan',
    'konkan',
    'ghats',
];
const REEFER_CARRIER_MIX: readonly CarrierKey[] = ['ghats', 'ghats', 'konkan'];

const CANCEL_REASONS = {
    carrier: ['Load not ready at origin', 'Vehicle reassigned to another lane'],
    late: ['Truck breakdown on the Mumbai-Nashik highway', 'Driver unavailable'],
    operator: ['Door blocked for maintenance', 'Inbound stock hold from quality team'],
} as const;

const WAIVER_REASON = 'Gate access blocked by municipal road work';

export interface SeedPlan {
    organizations: Prisma.OrganizationCreateManyInput[];
    users: Prisma.UserCreateManyInput[];
    subscriptions: Prisma.SubscriptionCreateManyInput[];
    facilities: Prisma.FacilityCreateManyInput[];
    dockDoors: Prisma.DockDoorCreateManyInput[];
    appointments: Prisma.AppointmentCreateManyInput[];
    payments: Prisma.PaymentCreateManyInput[];
    appointmentEvents: Prisma.AppointmentEventCreateManyInput[];
    ledgerEntries: Prisma.LedgerEntryCreateManyInput[];
}

export type SeedCounts = Record<keyof SeedPlan, number>;

export interface SeedResult {
    status: 'seeded' | 'skipped';
    anchorDate: string;
    rows: SeedCounts;
}

interface Rng {
    int: (min: number, max: number) => number;
    chance: (probability: number) => boolean;
    pick: <T>(items: readonly T[]) => T;
}

interface Carrier extends CarrierProfile {
    orgId: string;
    dispatcherId: string;
}

interface Door {
    id: string;
    code: string;
    doorType: DoorType;
}

interface PlannedAppointment {
    id: string;
    key: string;
    carrier: Carrier;
    door: Door;
    startsAt: Date;
}

interface JournalLine {
    account: LedgerAccount;
    direction: 'DEBIT' | 'CREDIT';
    amountPaise: number;
}

interface ReceivableLine {
    carrierKey: CarrierKey;
    appointment: PlannedAppointment;
    at: Date;
    signedPaise: number;
}

interface EventOptions {
    actorUserId?: string;
    paymentId?: string;
    details?: Prisma.InputJsonValue;
    journal?: JournalLine[];
}

// mulberry32: a fixed seed makes every run with the same anchor date produce identical rows.
const createRng = (seed: number): Rng => {
    let state = seed >>> 0;

    const next = (): number => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };

    const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));

    const pick = <T>(items: readonly T[]): T => {
        const item = items[int(0, items.length - 1)];

        if (item === undefined) {
            throw new Error('Cannot pick from an empty list');
        }

        return item;
    };

    return { int, chance: (probability) => next() < probability, pick };
};

const digest = (key: string): Buffer =>
    createHash('sha256').update(`baypulse-seed:${key}`).digest();

// Timestamp bits = the row's business time, random bits = a stable key: ids keep B-tree order
// (doors sort by code, so "first free door by id" picks D01 first) and every re-plan matches.
const seedId = (key: string, at: Date): string =>
    uuidv7({ msecs: at.getTime(), random: digest(key) });

const gatewayId = (prefix: 'order' | 'pay', key: string): string => {
    const body = digest(`${prefix}:${key}`)
        .toString('base64')
        .replace(/[^A-Za-z0-9]/g, '');
    return `${prefix}_${body.slice(0, 14)}`;
};

const shiftDate = (date: string, days: number): string =>
    new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);

const localTime = (date: string, minuteOfDay: number, seconds = 0): Date => {
    const midnightUtc = Date.parse(`${date}T00:00:00.000Z`);
    return new Date(midnightUtc - KOLKATA_OFFSET_MS + minuteOfDay * MINUTE_MS + seconds * 1_000);
};

const addMinutes = (at: Date, minutes: number): Date =>
    new Date(at.getTime() + minutes * MINUTE_MS);

const timeOfDay = (minuteOfDay: number): Date => new Date(minuteOfDay * MINUTE_MS);

const later = (left: Date, right: Date): Date => (left > right ? left : right);

const transfer = (
    debit: LedgerAccount,
    credit: LedgerAccount,
    amountPaise: number,
): JournalLine[] => [
    { account: debit, direction: 'DEBIT', amountPaise },
    { account: credit, direction: 'CREDIT', amountPaise },
];

const emptyPlan = (): SeedPlan => ({
    organizations: [],
    users: [],
    subscriptions: [],
    facilities: [],
    dockDoors: [],
    appointments: [],
    payments: [],
    appointmentEvents: [],
    ledgerEntries: [],
});

export const todayInKolkata = (): string =>
    new Intl.DateTimeFormat('en-CA', { timeZone: FACILITY.timezone }).format(new Date());

export const buildSeedPlan = (
    anchorDate: string,
    platformAdminPasswordHash: string = DEMO_PASSWORD_HASH,
): SeedPlan => {
    const rng = createRng(RNG_SEED);
    const plan = emptyPlan();
    const receivables: ReceivableLine[] = [];
    const doorFreeAt = new Map<string, Date>();
    const waiverCandidates: { appointment: PlannedAppointment; noShowAt: Date }[] = [];

    const at = (dayOffset: number, minuteOfDay: number, seconds = 0): Date =>
        localTime(shiftDate(anchorDate, dayOffset), minuteOfDay, seconds);

    const addUser = (
        key: string,
        user: Omit<Prisma.UserCreateManyInput, 'id' | 'passwordHash' | 'emailVerifiedAt'>,
        createdAt: Date,
        passwordHash: string = DEMO_PASSWORD_HASH,
    ): string => {
        const id = seedId(`user:${key}`, createdAt);
        plan.users.push({
            id,
            ...user,
            passwordHash,
            emailVerifiedAt: addMinutes(createdAt, 5),
            createdAt,
        });
        return id;
    };

    const operatorCreatedAt = at(-45, 9 * 60 + 30);
    const operatorId = seedId('org:sahyadri', operatorCreatedAt);
    plan.organizations.push({
        id: operatorId,
        type: 'OPERATOR',
        name: 'Sahyadri Agro Foods',
        createdAt: operatorCreatedAt,
    });

    const adminId = addUser(
        'operator-admin',
        {
            organizationId: operatorId,
            email: 'ananya.kulkarni@sahyadriagro.test',
            displayName: 'Ananya Kulkarni',
            role: 'OPERATOR_ADMIN',
        },
        addMinutes(operatorCreatedAt, 1),
    );
    const clerkId = addUser(
        'gate-clerk',
        {
            organizationId: operatorId,
            email: 'gate.bhiwandi@sahyadriagro.test',
            displayName: 'Rahul Patil',
            role: 'GATE_CLERK',
        },
        at(-44, 11 * 60),
    );
    addUser(
        'platform-admin',
        {
            organizationId: null,
            email: 'platform.admin@baypulse.test',
            displayName: 'Platform Admin',
            role: 'PLATFORM_ADMIN',
        },
        at(-60, 9 * 60),
        platformAdminPasswordHash,
    );

    const carriers = new Map<CarrierKey, Carrier>();

    CARRIERS.forEach((profile, index) => {
        const createdAt = at(-44 + index, 14 * 60);
        const orgId = seedId(`org:${profile.key}`, createdAt);

        plan.organizations.push({ id: orgId, type: 'CARRIER', name: profile.name, createdAt });

        const dispatcherId = addUser(
            `dispatcher:${profile.key}`,
            {
                organizationId: orgId,
                email: profile.dispatcherEmail,
                displayName: profile.dispatcherName,
                role: 'CARRIER_DISPATCHER',
            },
            addMinutes(createdAt, 2),
        );

        carriers.set(profile.key, { ...profile, orgId, dispatcherId });
    });

    const carrierFor = (key: CarrierKey): Carrier => {
        const carrier = carriers.get(key);

        if (carrier === undefined) {
            throw new Error(`Unknown carrier ${key}`);
        }

        return carrier;
    };

    // Two back-to-back Pro periods: the renewal was paid early, so it starts at the old period_end.
    const proPeriods = [
        { key: 'first', capturedAt: at(-42, 10 * 60 + 15, 47), method: 'CARD' as const },
        { key: 'renewal', capturedAt: at(-14, 18 * 60 + 40, 47), method: 'UPI' as const },
    ];
    let latestPeriodEnd: Date | undefined;

    for (const period of proPeriods) {
        const periodStart = later(period.capturedAt, latestPeriodEnd ?? period.capturedAt);
        const periodEnd = addMinutes(periodStart, PRO_PERIOD_MINUTES);
        const subscriptionId = seedId(`subscription:${period.key}`, period.capturedAt);
        const createdAt = addMinutes(period.capturedAt, -2);

        plan.subscriptions.push({
            id: subscriptionId,
            organizationId: operatorId,
            plan: 'PRO',
            periodStart,
            periodEnd,
        });
        plan.payments.push({
            id: seedId(`payment:subscription:${period.key}`, createdAt),
            subscriptionId,
            amountPaise: PRO_PLAN_PAISE,
            status: 'CAPTURED',
            method: period.method,
            gatewayOrderId: gatewayId('order', `subscription:${period.key}`),
            gatewayPaymentId: gatewayId('pay', `subscription:${period.key}`),
            capturedAt: period.capturedAt,
            createdAt,
        });

        latestPeriodEnd = periodEnd;
    }

    const facilityCreatedAt = at(-45, 10 * 60);
    const facilityId = seedId('facility:bhiwandi-dc-1', facilityCreatedAt);

    plan.facilities.push({
        id: facilityId,
        organizationId: operatorId,
        name: FACILITY.name,
        timezone: FACILITY.timezone,
        bookingCode: SEED_BOOKING_CODE,
        opensAt: timeOfDay(FACILITY.opensMinute),
        closesAt: timeOfDay(FACILITY.closesMinute),
        slotMinutes: FACILITY.slotMinutes,
        maxSlotsPerBooking: FACILITY.maxSlotsPerBooking,
        graceMinutes: FACILITY.graceMinutes,
        freeMinutes: FACILITY.freeMinutes,
        lateCancelWindowMinutes: FACILITY.lateCancelWindowMinutes,
        maxDailyAppointments: FACILITY.maxDailyAppointments,
        detentionBlockPaise: FACILITY.detentionBlockPaise,
        lumperPalletPaise: FACILITY.lumperPalletPaise,
        noShowFeePaise: FACILITY.noShowFeePaise,
        lateCancelFeePaise: FACILITY.lateCancelFeePaise,
        createdAt: facilityCreatedAt,
    });

    const doors: Door[] = DOORS.map((door, index) => ({
        id: seedId(`door:${door.code}`, addMinutes(facilityCreatedAt, index + 1)),
        ...door,
    }));

    for (const door of doors) {
        plan.dockDoors.push({ id: door.id, facilityId, code: door.code, doorType: door.doorType });
    }

    const addEvent = (
        appointment: PlannedAppointment,
        eventType: AppointmentEventType,
        occurredAt: Date,
        options: EventOptions = {},
    ): void => {
        const { actorUserId, paymentId, details, journal = [] } = options;
        const eventKey = `${appointment.key}:${eventType}:${occurredAt.getTime()}`;
        const eventId = seedId(eventKey, occurredAt);

        plan.appointmentEvents.push({
            id: eventId,
            appointmentId: appointment.id,
            eventType,
            actorUserId,
            paymentId,
            occurredAt,
            details,
        });

        journal.forEach((line, index) => {
            plan.ledgerEntries.push({
                id: seedId(`${eventKey}:${index}`, occurredAt),
                eventId,
                ...line,
            });

            if (line.account === 'CARRIER_RECEIVABLE') {
                const signedPaise =
                    line.direction === 'DEBIT' ? line.amountPaise : -line.amountPaise;
                receivables.push({
                    carrierKey: appointment.carrier.key,
                    appointment,
                    at: occurredAt,
                    signedPaise,
                });
            }
        });
    };

    // Trucks queue behind a busy door, so yard congestion (not a random flag) causes detention.
    const completeVisit = (
        appointment: PlannedAppointment,
        checkedInAt: Date,
        pallets: number,
    ): number => {
        const { door, startsAt } = appointment;
        const readyAt = addMinutes(checkedInAt, rng.int(4, 15));
        const busyUntil = doorFreeAt.get(door.id);
        const atDoorAt =
            busyUntil !== undefined && busyUntil > readyAt
                ? addMinutes(busyUntil, rng.int(2, 6))
                : readyAt;

        addEvent(appointment, 'CHECKED_IN', checkedInAt, { actorUserId: clerkId });
        addEvent(appointment, 'AT_DOOR', atDoorAt, { actorUserId: clerkId });

        let palletCount = pallets;

        if (rng.chance(0.06)) {
            const counted = Math.min(99, Math.max(1, pallets + rng.pick([-4, -2, 2, 3, 5])));
            addEvent(appointment, 'PALLETS_UPDATED', addMinutes(atDoorAt, 5), {
                actorUserId: clerkId,
                details: { previousPalletCount: pallets, palletCount: counted },
            });
            palletCount = counted;
        }

        const slowUnload = rng.chance(0.15) ? rng.int(45, 150) : 0;
        const departedAt = addMinutes(atDoorAt, 15 + Math.round(palletCount * 1.6) + slowUnload);
        doorFreeAt.set(door.id, departedAt);

        // Dwell counts whole minutes from max(check-in, start); only full 15-min blocks bill.
        const clockStart = later(checkedInAt, startsAt);
        const dwellMinutes = Math.floor((departedAt.getTime() - clockStart.getTime()) / MINUTE_MS);
        const blocks = Math.floor(
            Math.max(0, dwellMinutes - FACILITY.freeMinutes) / DETENTION_BLOCK_MINUTES,
        );
        const detentionPaise = blocks * FACILITY.detentionBlockPaise;
        const lumperPaise = palletCount * FACILITY.lumperPalletPaise;
        const journal = transfer('CARRIER_RECEIVABLE', 'LUMPER_REVENUE', lumperPaise);

        if (detentionPaise > 0) {
            journal.push(...transfer('DETENTION_EXPENSE', 'CARRIER_RECEIVABLE', detentionPaise));
        }

        addEvent(appointment, 'COMPLETED', departedAt, { actorUserId: clerkId, journal });
        return palletCount;
    };

    const planAppointment = (dayOffset: number, door: Door, startSlot: number, slots: number) => {
        const date = shiftDate(anchorDate, dayOffset);
        const startsAt = localTime(date, FACILITY.opensMinute + startSlot * FACILITY.slotMinutes);
        const endsAt = addMinutes(startsAt, slots * FACILITY.slotMinutes);
        const carrierMix = door.doorType === 'REEFER' ? REEFER_CARRIER_MIX : DRY_CARRIER_MIX;
        const carrier = carrierFor(rng.pick(carrierMix));
        const isHistory = dayOffset < 0;
        const isWalkIn = isHistory && rng.chance(0.07);
        const bookedPallets = door.doorType === 'REEFER' ? rng.int(8, 22) : rng.int(4, 30);
        const loadReference = `PO-${rng.int(4_100_000, 4_899_999)}`;

        let bookedAt: Date;

        if (isWalkIn) {
            bookedAt = addMinutes(startsAt, rng.int(0, FACILITY.slotMinutes - 1));
        } else if (isHistory) {
            bookedAt = addMinutes(startsAt, -rng.int(26 * 60, 6 * 24 * 60));
        } else {
            bookedAt = at(-rng.int(1, 5), rng.int(9 * 60, 19 * 60));
        }

        const key = `appointment:${date}:${door.code}:${startSlot}`;
        const appointment: PlannedAppointment = {
            id: seedId(key, bookedAt),
            key,
            carrier,
            door,
            startsAt,
        };
        let status: AppointmentStatus = 'CONFIRMED';
        let palletCount = bookedPallets;

        addEvent(appointment, 'CONFIRMED', bookedAt, {
            actorUserId: isWalkIn ? clerkId : carrier.dispatcherId,
        });

        if (isWalkIn) {
            palletCount = completeVisit(
                appointment,
                new Date(bookedAt.getTime() + 30_000),
                bookedPallets,
            );
            status = 'COMPLETED';
        } else if (isHistory) {
            const leadMinutes = (startsAt.getTime() - bookedAt.getTime()) / MINUTE_MS;

            if (leadMinutes >= 2 * 24 * 60 && rng.chance(0.05)) {
                const previousStartsAt = addMinutes(
                    startsAt,
                    -FACILITY.slotMinutes * rng.pick([2, 4, 6]),
                );
                addEvent(
                    appointment,
                    'RESCHEDULED',
                    addMinutes(bookedAt, rng.int(3 * 60, 20 * 60)),
                    {
                        actorUserId: carrier.dispatcherId,
                        details: { previousStartsAt: previousStartsAt.toISOString() },
                    },
                );
            }

            const outcome = rng.int(1, 100);

            if (outcome <= 5) {
                const noShowAt = addMinutes(startsAt, FACILITY.graceMinutes + rng.int(0, 2));
                addEvent(appointment, 'NO_SHOW', noShowAt, {
                    journal: transfer(
                        'CARRIER_RECEIVABLE',
                        'NO_SHOW_REVENUE',
                        FACILITY.noShowFeePaise,
                    ),
                });
                status = 'NO_SHOW';

                if (carrier.key !== 'deccan' && dayOffset <= -3) {
                    waiverCandidates.push({ appointment, noShowAt });
                }
            } else if (outcome <= 13) {
                const kind = rng.int(1, 10);

                if (kind <= 5) {
                    addEvent(
                        appointment,
                        'CANCELLED',
                        addMinutes(startsAt, -rng.int(5 * 60, 20 * 60)),
                        {
                            actorUserId: carrier.dispatcherId,
                            details: { reason: rng.pick(CANCEL_REASONS.carrier) },
                        },
                    );
                } else if (kind <= 8) {
                    // Inside the late-cancel window, so the carrier pays the late-cancel fee.
                    addEvent(appointment, 'CANCELLED', addMinutes(startsAt, -rng.int(10, 200)), {
                        actorUserId: carrier.dispatcherId,
                        details: { reason: rng.pick(CANCEL_REASONS.late) },
                        journal: transfer(
                            'CARRIER_RECEIVABLE',
                            'LATE_CANCEL_REVENUE',
                            FACILITY.lateCancelFeePaise,
                        ),
                    });
                } else {
                    addEvent(
                        appointment,
                        'CANCELLED',
                        addMinutes(startsAt, -rng.int(2 * 60, 20 * 60)),
                        {
                            actorUserId: adminId,
                            details: { reason: rng.pick(CANCEL_REASONS.operator) },
                        },
                    );
                }

                status = 'CANCELLED';
            } else {
                const checkedInAt = addMinutes(startsAt, rng.int(-45, FACILITY.graceMinutes - 1));
                palletCount = completeVisit(appointment, checkedInAt, bookedPallets);
                status = 'COMPLETED';
            }
        }

        plan.appointments.push({
            id: appointment.id,
            dockDoorId: door.id,
            carrierOrgId: carrier.orgId,
            startsAt,
            endsAt,
            palletCount,
            loadReference,
            status,
            isWalkIn,
        });
    };

    for (let dayOffset = -HISTORY_DAYS; dayOffset <= FUTURE_DAYS; dayOffset += 1) {
        const date = shiftDate(anchorDate, dayOffset);
        const isSunday = new Date(`${date}T00:00:00.000Z`).getUTCDay() === 0;
        const target = isSunday ? rng.int(6, 9) : rng.int(14, 20);
        const taken = new Set<string>();
        const placements: { doorIndex: number; startSlot: number; slots: number }[] = [];

        for (let attempt = 0; attempt < 400 && placements.length < target; attempt += 1) {
            const doorIndex = rng.int(0, doors.length - 1);
            const slots = rng.pick(SLOT_COUNTS);
            const startSlot = rng.int(0, SLOTS_PER_DAY - slots);
            const cells = Array.from(
                { length: slots },
                (_, step) => `${doorIndex}:${startSlot + step}`,
            );

            if (cells.some((cell) => taken.has(cell))) {
                continue;
            }

            cells.forEach((cell) => taken.add(cell));
            placements.push({ doorIndex, startSlot, slots });
        }

        // Per-door start order, so each door's queue (doorFreeAt) advances chronologically.
        placements.sort((a, b) => a.doorIndex - b.doorIndex || a.startSlot - b.startSlot);

        for (const { doorIndex, startSlot, slots } of placements) {
            const door = doors[doorIndex];

            if (door === undefined) {
                throw new Error(`Door index ${doorIndex} out of range`);
            }

            planAppointment(dayOffset, door, startSlot, slots);
        }
    }

    for (const { appointment, noShowAt } of waiverCandidates.slice(0, 2)) {
        addEvent(appointment, 'FEE_WAIVED', addMinutes(noShowAt, 20 * 60), {
            actorUserId: adminId,
            details: { reason: WAIVER_REASON },
            journal: transfer('NO_SHOW_REVENUE', 'CARRIER_RECEIVABLE', FACILITY.noShowFeePaise),
        });
    }

    // A settlement pays the whole pair balance and anchors on the newest charged appointment.
    const openBalance = (carrierKey: CarrierKey, before: Date) => {
        const lines = receivables.filter(
            (line) => line.carrierKey === carrierKey && line.at < before,
        );
        const balancePaise = lines.reduce((sum, line) => sum + line.signedPaise, 0);
        const anchor = lines.reduce<PlannedAppointment | undefined>((newest, line) => {
            const candidate = line.appointment;
            return newest === undefined || candidate.startsAt > newest.startsAt
                ? candidate
                : newest;
        }, undefined);

        return { balancePaise, anchor };
    };

    for (const carrier of carriers.values()) {
        for (const settlement of carrier.settlements) {
            const capturedAt = at(settlement.dayOffset, settlement.minuteOfDay, 47);
            const { balancePaise, anchor } = openBalance(carrier.key, capturedAt);

            if (anchor === undefined || balancePaise <= 0) {
                continue;
            }

            const paymentKey = `settlement:${carrier.key}:${settlement.dayOffset}`;
            const createdAt = addMinutes(capturedAt, -3);
            const paymentId = seedId(paymentKey, createdAt);

            plan.payments.push({
                id: paymentId,
                appointmentId: anchor.id,
                amountPaise: balancePaise,
                status: 'CAPTURED',
                method: settlement.method,
                gatewayOrderId: gatewayId('order', paymentKey),
                gatewayPaymentId: gatewayId('pay', paymentKey),
                capturedAt,
                createdAt,
            });
            addEvent(anchor, 'PAYMENT_CAPTURED', capturedAt, {
                paymentId,
                journal: transfer('GATEWAY_CLEARING', 'CARRIER_RECEIVABLE', balancePaise),
            });
        }

        if (carrier.expiredCheckoutDayOffset !== undefined) {
            const createdAt = at(carrier.expiredCheckoutDayOffset, 15 * 60, 47);
            const { balancePaise, anchor } = openBalance(carrier.key, createdAt);

            if (anchor !== undefined && balancePaise > 0) {
                const paymentKey = `checkout:${carrier.key}:${carrier.expiredCheckoutDayOffset}`;
                plan.payments.push({
                    id: seedId(paymentKey, createdAt),
                    appointmentId: anchor.id,
                    amountPaise: balancePaise,
                    status: 'EXPIRED',
                    gatewayOrderId: gatewayId('order', paymentKey),
                    createdAt,
                });
            }
        }
    }

    return plan;
};

const countRows = (plan: SeedPlan): SeedCounts => ({
    organizations: plan.organizations.length,
    users: plan.users.length,
    subscriptions: plan.subscriptions.length,
    facilities: plan.facilities.length,
    dockDoors: plan.dockDoors.length,
    appointments: plan.appointments.length,
    payments: plan.payments.length,
    appointmentEvents: plan.appointmentEvents.length,
    ledgerEntries: plan.ledgerEntries.length,
});

export const seedReferenceData = async (
    client: PrismaClient,
    anchorDate: string,
    platformAdminPasswordHash?: string,
): Promise<SeedResult> => {
    // Built before the transaction opens, so no CPU work holds a connection idle in transaction.
    const plan = buildSeedPlan(anchorDate, platformAdminPasswordHash);

    return client.$transaction(
        async (tx) => {
            // Serializes concurrent seed runs; the second one then sees the facility and skips.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('baypulse:seed'))`;

            const existing = await tx.facility.findUnique({
                where: { bookingCode: SEED_BOOKING_CODE },
                select: { id: true },
            });

            if (existing !== null) {
                return { status: 'skipped', anchorDate, rows: countRows(emptyPlan()) };
            }

            // FK order; the deferred journal-balance trigger checks every journal once at COMMIT.
            await tx.organization.createMany({ data: plan.organizations });
            await tx.user.createMany({ data: plan.users });
            await tx.subscription.createMany({ data: plan.subscriptions });
            await tx.facility.createMany({ data: plan.facilities });
            await tx.dockDoor.createMany({ data: plan.dockDoors });
            await tx.appointment.createMany({ data: plan.appointments });
            await tx.payment.createMany({ data: plan.payments });
            await tx.appointmentEvent.createMany({ data: plan.appointmentEvents });
            await tx.ledgerEntry.createMany({ data: plan.ledgerEntries });

            return { status: 'seeded', anchorDate, rows: countRows(plan) };
        },
        { maxWait: 5_000, timeout: 60_000 },
    );
};

const resolveAnchorDate = (value: string | undefined): string => {
    if (value === undefined || value === '') {
        return todayInKolkata();
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
        throw new Error(`SEED_ANCHOR_DATE must be YYYY-MM-DD, received "${value}"`);
    }

    return value;
};

/** Where the seed is about to write, and what the caller allowed. */
export interface SeedTarget {
    databaseUrl: string;
    nodeEnv: string;
    demoMode: boolean;
    adminPassword: string | undefined;
}

const isLocalTarget = (target: SeedTarget): boolean => {
    const { hostname } = new URL(target.databaseUrl);
    return target.nodeEnv !== 'production' && LOCAL_DATABASE_HOSTS.has(hostname);
};

/**
 * Null means the published demo password is fine. The platform admin can read every
 * organization, so on any database that is not local it must get a private password.
 */
export const resolveAdminPassword = (target: SeedTarget): string | null => {
    const password = target.adminPassword === '' ? undefined : target.adminPassword;
    const isLocal = isLocalTarget(target);

    if (!isLocal && !target.demoMode) {
        throw new Error('Refusing to seed a database that is not local without DEMO_MODE=true');
    }

    if (password === undefined) {
        if (isLocal) {
            return null;
        }

        throw new Error(
            'SEED_PLATFORM_ADMIN_PASSWORD is required for a database that is not local',
        );
    }

    if (password === DEMO_PASSWORD) {
        throw new Error(
            'SEED_PLATFORM_ADMIN_PASSWORD must differ from the published demo password',
        );
    }

    if (
        password.length < MIN_ADMIN_PASSWORD_LENGTH ||
        password.length > MAX_ADMIN_PASSWORD_LENGTH
    ) {
        throw new Error('SEED_PLATFORM_ADMIN_PASSWORD must be 12 to 128 characters long');
    }

    return password;
};

const main = async (): Promise<void> => {
    const logger = createLogger('seed');

    const adminPassword = resolveAdminPassword({
        databaseUrl: env.DATABASE_URL,
        nodeEnv: env.NODE_ENV,
        demoMode: env.DEMO_MODE,
        adminPassword: process.env.SEED_PLATFORM_ADMIN_PASSWORD,
    });

    try {
        const anchorDate = resolveAnchorDate(process.env.SEED_ANCHOR_DATE);
        const adminHash = adminPassword === null ? undefined : await hashPassword(adminPassword);
        const result = await seedReferenceData(prisma, anchorDate, adminHash);
        const message =
            result.status === 'seeded'
                ? 'Reference data seeded'
                : `Skipped: facility ${SEED_BOOKING_CODE} already exists`;

        logger.info(result, message);
    } finally {
        await closeDatabase();
    }
};

const isEntryPoint =
    process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
    main().catch((error: unknown) => {
        console.error(error);
        process.exitCode = 1;
    });
}
