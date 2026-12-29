import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

import type { UserRole } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { redis } from '../../src/infra/redis/redis-client.js';
import { signAccessToken, type AccessClaims } from '../../src/modules/identity/token.service.js';
import { newId } from '../../src/shared/ids.js';
import { uniqueEmail } from './db-fixtures.js';

export interface Caller {
    claims: AccessClaims;
    bearer: string;
}

export interface Gate {
    promise: Promise<void>;
    open: () => void;
}

/** A fresh organization with a random name; ids never repeat across runs (UUIDv7). */
export const createOrganization = async (type: 'OPERATOR' | 'CARRIER'): Promise<string> => {
    const organization = await prisma.organization.create({
        data: { type, name: `Org ${newId().slice(-8)}` },
    });

    return organization.id;
};

/**
 * Gives an operator a Pro period that started a day ago and ends `secondsLeft` from now,
 * both measured on the database clock that entitlements read.
 */
export const grantPro = async (orgId: string, secondsLeft = 30 * 24 * 60 * 60): Promise<void> => {
    await prisma.$executeRaw`
        INSERT INTO subscriptions (id, organization_id, plan, period_start, period_end)
        VALUES (${newId()}::uuid, ${orgId}::uuid, 'PRO', now() - interval '1 day',
                now() + ${secondsLeft}::int * interval '1 second')
    `;
};

/** A user row with a matching access token: requireAuth compares the two on every request. */
export const callerFor = async (orgId: string | null, role: UserRole | null): Promise<Caller> => {
    const user = await prisma.user.create({
        data: {
            email: uniqueEmail(),
            displayName: 'Rahul Patil',
            organizationId: orgId,
            role,
            emailVerifiedAt: new Date(),
        },
    });
    const claims: AccessClaims = { userId: user.id, role, orgId };
    return { claims, bearer: `Bearer ${await signAccessToken(claims)}` };
};

/** Simulates a Redis outage for the shared client, then always restores the connection. */
export const whileRedisDown = async <T>(work: () => Promise<T>): Promise<T> => {
    const closed = once(redis, 'end');
    redis.disconnect();
    await closed;

    try {
        return await work();
    } finally {
        await redis.connect();
    }
};

export const createGate = (): Gate => {
    let open = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
        open = resolve;
    });

    return { promise, open: () => open() };
};

/** Polls a condition every 10 ms for up to 2 s; throws if it never becomes true. */
export const waitFor = async (condition: () => boolean): Promise<void> => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
        if (condition()) {
            return;
        }

        await sleep(10);
    }

    throw new Error('Condition not met within 2 s');
};
