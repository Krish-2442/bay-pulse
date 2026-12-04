import { describe, expect, it } from 'vitest';

import { canonicalJson, requestFingerprint } from '../../src/infra/redis/idempotency.middleware.js';
import {
    buildEntitlements,
    cacheTtlSeconds,
    ENTITLEMENTS_TTL_SECONDS,
} from '../../src/modules/billing/entitlements.service.js';

const booking = {
    method: 'POST',
    route: '/api/v1/facilities/:fid/appointments',
    params: { fid: '019ad4c2-6f2b-7c4e-8d3e-5a9f7b2c3d4e' },
    body: { startsAt: '2026-12-04T09:00:00.000Z', slots: 2, load: { ref: 'PO-1', pallets: 12 } },
};

describe('requestFingerprint', () => {
    it('ignores object key order at every depth', () => {
        const reordered = {
            ...booking,
            body: { load: { pallets: 12, ref: 'PO-1' }, slots: 2, startsAt: booking.body.startsAt },
        };

        expect(canonicalJson(reordered.body)).toBe(canonicalJson(booking.body));
        expect(requestFingerprint(reordered)).toBe(requestFingerprint(booking));
        expect(requestFingerprint(booking)).toMatch(/^[0-9a-f]{64}$/);
    });

    it('changes with the method, the route pattern, a param or any body value', () => {
        const original = requestFingerprint(booking);
        const variants = [
            { ...booking, method: 'PUT' },
            { ...booking, route: '/api/v1/facilities/:fid/walk-ins' },
            { ...booking, params: { fid: '019ad4c2-8b4d-7e6a-8f5a-7c1b9d4e5f6a' } },
            { ...booking, body: { ...booking.body, load: { ref: 'PO-1', pallets: 13 } } },
        ];

        for (const variant of variants) {
            expect(requestFingerprint(variant)).not.toBe(original);
        }
    });

    it('keeps array order significant and treats a missing body like null', () => {
        const ordered = { ...booking, body: { doors: ['D1', 'D2'] } };
        const swapped = { ...booking, body: { doors: ['D2', 'D1'] } };

        expect(requestFingerprint(ordered)).not.toBe(requestFingerprint(swapped));
        expect(requestFingerprint({ ...booking, body: undefined })).toBe(
            requestFingerprint({ ...booking, body: null }),
        );
    });
});

describe('entitlements mapping', () => {
    it('puts an operator on Pro limits only while it has a current period', () => {
        const operator = { type: 'OPERATOR', status: 'ACTIVE' } as const;
        const free = buildEntitlements({ ...operator, proSecondsLeft: null });
        const pro = buildEntitlements({ ...operator, proSecondsLeft: 3600 });

        expect(free).toEqual({
            type: 'OPERATOR',
            status: 'ACTIVE',
            plan: 'FREE',
            limits: { requestsPerMinute: 60, bookingHorizonDays: 7 },
        });
        expect(pro.plan).toBe('PRO');
        expect(pro.limits).toEqual({ requestsPerMinute: 600, bookingHorizonDays: 30 });
    });

    it('keeps carriers on Free limits even if a subscription row exists', () => {
        const carrier = buildEntitlements({
            type: 'CARRIER',
            status: 'ACTIVE',
            proSecondsLeft: 60,
        });

        expect(carrier.plan).toBe('FREE');
        expect(carrier.limits.requestsPerMinute).toBe(60);
    });

    it('caches for 300 s, but never past the end of the paid period', () => {
        expect(cacheTtlSeconds(null)).toBe(ENTITLEMENTS_TTL_SECONDS);
        expect(cacheTtlSeconds(86_400)).toBe(300);
        expect(cacheTtlSeconds(42)).toBe(42);
        expect(cacheTtlSeconds(0)).toBe(1);
    });
});
