import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import type { OrgType, UserRole } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import type { MailMessage } from '../../src/infra/mail/mailer.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { latestInvitationKey } from '../../src/modules/identity/orgs.service.js';
import {
    issueRefreshToken,
    newOpaqueToken,
    sha256Hex,
    signAccessToken,
} from '../../src/modules/identity/token.service.js';
import { newId } from '../../src/shared/ids.js';
import { createLogger } from '../../src/shared/logger.js';
import { uniqueEmail } from '../helpers/db-fixtures.js';

const outbox = vi.hoisted((): MailMessage[] => []);

vi.mock('../../src/infra/mail/mailer.js', () => ({
    sendMail: async (message: MailMessage): Promise<void> => {
        outbox.push(message);
    },
}));

type Method = 'get' | 'post' | 'patch' | 'delete';

interface Account {
    id: string;
    email: string;
    orgId: string | null;
    bearer: string;
}

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

beforeAll(async () => {
    await redis.connect();
});

afterAll(async () => {
    await closeRedis();
});

const uniqueName = (): string => `Org ${randomUUID().slice(0, 8)}`;

const createOrg = async (type: OrgType, name = uniqueName()): Promise<string> => {
    const organization = await prisma.organization.create({ data: { type, name } });
    return organization.id;
};

// Access tokens are minted directly; password and OAuth sign-in have their own test files.
const createAccount = async (orgId: string | null, role: UserRole | null): Promise<Account> => {
    const user = await prisma.user.create({
        data: {
            email: uniqueEmail(),
            displayName: 'Rahul Patil',
            organizationId: orgId,
            role,
            emailVerifiedAt: new Date(),
        },
    });
    const accessToken = await signAccessToken({ userId: user.id, role, orgId });

    return { id: user.id, email: user.email, orgId, bearer: `Bearer ${accessToken}` };
};

const api = (method: Method, path: string, account: Account) => {
    return request(app)[method](`/api/v1${path}`).set('Authorization', account.bearer);
};

const latestInviteTokenFor = (email: string): string => {
    const message = outbox.findLast((mail) => mail.to === email);
    const isInvitation = message?.template === 'invitation';
    const token = isInvitation ? new URL(message.data.acceptUrl).searchParams.get('token') : null;

    if (token === null) {
        throw new Error(`No invitation was sent to ${email}`);
    }

    return token;
};

const invite = (from: Account, email: string, role: UserRole = 'GATE_CLERK') => {
    return api('post', '/invitations', from).send({ email, role });
};

/** What the browser does after joining: a new token that names the current organization. */
const withFreshToken = async (account: Account): Promise<Account> => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: account.id } });
    const claims = { userId: user.id, role: user.role, orgId: user.organizationId };

    return {
        ...account,
        orgId: user.organizationId,
        bearer: `Bearer ${await signAccessToken(claims)}`,
    };
};

const accept = (invitee: Account, token: string) => {
    return api('post', '/invitations/accept', invitee).send({ token });
};

const idsOf = (items: Array<{ id: string }>): string[] => items.map((item) => item.id);

describe('onboarding: POST /organizations', () => {
    it('makes the creator admin of a new operator org and refuses a second one', async () => {
        const newcomer = await createAccount(null, null);
        const name = uniqueName();

        const onboard = (account: Account, type: OrgType, orgName: string) => {
            return api('post', '/organizations', account).send({ type, name: orgName });
        };
        const created = await onboard(newcomer, 'OPERATOR', name);
        const again = await onboard(await withFreshToken(newcomer), 'CARRIER', uniqueName());

        expect(created.status).toBe(201);
        expect(created.body.data).toMatchObject({
            id: newcomer.id,
            role: 'OPERATOR_ADMIN',
            organization: { name, type: 'OPERATOR', status: 'ACTIVE' },
        });
        expect(again.status).toBe(409);
        expect(again.body.error.code).toBe('INVALID_STATE');
    });

    it('lets exactly one of five concurrent onboarding requests create an org', async () => {
        const newcomer = await createAccount(null, null);
        const name = uniqueName();

        const racers = Array.from({ length: 5 }, () => {
            return api('post', '/organizations', newcomer).send({ type: 'CARRIER', name });
        });
        const responses = await Promise.all(racers);
        const created = responses.filter((response) => response.status === 201);
        const refused = responses.filter((response) => response.status !== 201);

        expect(created).toHaveLength(1);
        // 409 from the guarded update, or 401 when the token was already outdated on arrival.
        for (const response of refused) {
            expect([401, 409]).toContain(response.status);
        }
        expect(await prisma.organization.count({ where: { name } })).toBe(1);
    });
});

describe('invitations', () => {
    it('stores only the token hash for 7 days and lets the invitee join once', async () => {
        const orgId = await createOrg('OPERATOR');
        const admin = await createAccount(orgId, 'OPERATOR_ADMIN');
        const invitee = await createAccount(null, null);

        const invited = await api('post', '/invitations', admin).send({
            email: invitee.email,
            role: 'GATE_CLERK',
        });
        const token = latestInviteTokenFor(invitee.email);
        const key = `invite:${sha256Hex(token)}`;
        const ttl = await redis.ttl(key);
        const stored: unknown = JSON.parse((await redis.get(key)) ?? 'null');
        const accepted = await api('post', '/invitations/accept', invitee).send({ token });
        const replay = await accept(await withFreshToken(invitee), token);

        expect(invited.status).toBe(201);
        expect(invited.body.data).toMatchObject({ email: invitee.email, role: 'GATE_CLERK' });
        expect(ttl).toBeGreaterThan(604_000);
        expect(ttl).toBeLessThanOrEqual(604_800);
        expect(stored).toEqual({
            organizationId: orgId,
            email: invitee.email,
            role: 'GATE_CLERK',
            inviterUserId: admin.id,
        });
        expect(accepted.status).toBe(200);
        expect(accepted.body.data).toMatchObject({
            role: 'GATE_CLERK',
            organization: { id: orgId },
        });
        expect(replay.status).toBe(400);
        expect(await redis.exists(key)).toBe(0);
    });

    it('accepts only roles that fit the organization type', async () => {
        const operatorAdmin = await createAccount(await createOrg('OPERATOR'), 'OPERATOR_ADMIN');
        const dispatcher = await createAccount(await createOrg('CARRIER'), 'CARRIER_DISPATCHER');

        const dispatcherAtOperator = await invite(
            operatorAdmin,
            uniqueEmail(),
            'CARRIER_DISPATCHER',
        );
        const clerkAtCarrier = await invite(dispatcher, uniqueEmail(), 'GATE_CLERK');
        const dispatcherAtCarrier = await invite(dispatcher, uniqueEmail(), 'CARRIER_DISPATCHER');

        expect(dispatcherAtOperator.status).toBe(400);
        expect(dispatcherAtOperator.body.error.details.issues[0].path).toBe('role');
        expect(clerkAtCarrier.status).toBe(400);
        expect(dispatcherAtCarrier.status).toBe(201);
    });

    it('is bound to the invited email, survives a wrong-account attempt and expires', async () => {
        const dispatcher = await createAccount(await createOrg('CARRIER'), 'CARRIER_DISPATCHER');
        const invitee = await createAccount(null, null);
        const stranger = await createAccount(null, null);

        await api('post', '/invitations', dispatcher).send({
            email: invitee.email,
            role: 'CARRIER_DISPATCHER',
        });
        const token = latestInviteTokenFor(invitee.email);
        const key = `invite:${sha256Hex(token)}`;
        const wrongAccount = await api('post', '/invitations/accept', stranger).send({ token });
        const stillUsable = await redis.exists(key);
        await redis.pexpire(key, 1);
        await sleep(20);
        const expired = await api('post', '/invitations/accept', invitee).send({ token });

        expect(wrongAccount.status).toBe(403);
        expect(stillUsable).toBe(1);
        expect(expired.status).toBe(400);
        expect(expired.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('works only with the newest invitation sent to an address', async () => {
        const orgId = await createOrg('OPERATOR');
        const admin = await createAccount(orgId, 'OPERATOR_ADMIN');
        const invitee = await createAccount(null, null);

        await invite(admin, invitee.email);
        const olderToken = latestInviteTokenFor(invitee.email);
        await invite(admin, invitee.email);
        const newerToken = latestInviteTokenFor(invitee.email);

        const superseded = await accept(invitee, olderToken);
        const accepted = await accept(invitee, newerToken);

        expect(superseded.status).toBe(400);
        expect(superseded.body.error.details.issues[0].code).toBe('invalid_token');
        expect(accepted.status).toBe(200);
        expect(await redis.exists(latestInvitationKey(orgId, invitee.email))).toBe(0);
    });

    it('never lets a removed member rejoin with a leftover invitation', async () => {
        const orgId = await createOrg('OPERATOR');
        const admin = await createAccount(orgId, 'OPERATOR_ADMIN');
        const invitee = await createAccount(null, null);

        await invite(admin, invitee.email);
        const usedToken = latestInviteTokenFor(invitee.email);
        await accept(invitee, usedToken);
        // Sent while the clerk is already a member, so nothing has consumed it.
        await invite(admin, invitee.email);
        const leftoverToken = latestInviteTokenFor(invitee.email);
        const removal = await api('delete', `/team/${invitee.id}`, admin);

        const rejoin = await accept(invitee, leftoverToken);
        const row = await prisma.user.findUniqueOrThrow({ where: { id: invitee.id } });

        expect(removal.status).toBe(204);
        expect(rejoin.status).toBe(400);
        expect(row).toMatchObject({ organizationId: null, role: null });
    });

    it('refuses an invitation whose sender is no longer an admin of the organization', async () => {
        const orgId = await createOrg('OPERATOR');
        const owner = await createAccount(orgId, 'OPERATOR_ADMIN');
        const formerAdmin = await createAccount(orgId, 'OPERATOR_ADMIN');
        const secondAddress = await createAccount(null, null);

        await invite(formerAdmin, secondAddress.email, 'OPERATOR_ADMIN');
        const token = latestInviteTokenFor(secondAddress.email);
        await api('delete', `/team/${formerAdmin.id}`, owner);

        const accepted = await accept(secondAddress, token);
        const row = await prisma.user.findUniqueOrThrow({ where: { id: secondAddress.id } });

        expect(accepted.status).toBe(400);
        expect(row.organizationId).toBeNull();
    });

    it('refuses an invitation stored before senders were recorded, without a 500', async () => {
        const orgId = await createOrg('OPERATOR');
        const invitee = await createAccount(null, null);
        const token = newOpaqueToken();
        const legacy = { organizationId: orgId, email: invitee.email, role: 'GATE_CLERK' };
        await redis.set(`invite:${sha256Hex(token)}`, JSON.stringify(legacy), 'EX', 60);

        const response = await accept(invitee, token);

        expect(response.status).toBe(400);
    });
});

describe('role and tenant guards', () => {
    it('keeps clerks, platform admins and other tenants out of team management', async () => {
        const orgId = await createOrg('OPERATOR');
        const admin = await createAccount(orgId, 'OPERATOR_ADMIN');
        const clerk = await createAccount(orgId, 'GATE_CLERK');
        const platformAdmin = await createAccount(null, 'PLATFORM_ADMIN');
        const outsider = await createAccount(await createOrg('CARRIER'), 'CARRIER_DISPATCHER');

        const clerkInvites = await api('post', '/invitations', clerk).send({
            email: uniqueEmail(),
            role: 'GATE_CLERK',
        });
        const clerkListsTeam = await api('get', '/team', clerk);
        const platformAdminListsTeam = await api('get', '/team', platformAdmin);
        const adminRemovesOutsider = await api('delete', `/team/${outsider.id}`, admin);
        const adminListsOrganizations = await api('get', '/admin/organizations', admin);
        const platformAdminOnboards = await api('post', '/organizations', platformAdmin).send({
            type: 'CARRIER',
            name: uniqueName(),
        });
        const outsiderRow = await prisma.user.findUniqueOrThrow({ where: { id: outsider.id } });

        expect(clerkInvites.status).toBe(403);
        expect(clerkListsTeam.status).toBe(403);
        expect(platformAdminListsTeam.status).toBe(403);
        expect(adminRemovesOutsider.status).toBe(404);
        expect(adminListsOrganizations.status).toBe(403);
        expect(platformAdminOnboards.status).toBe(409);
        expect(outsiderRow.organizationId).toBe(outsider.orgId);
    });
});

describe('team management', () => {
    it('lists only the members of the caller organization', async () => {
        const orgId = await createOrg('OPERATOR');
        const admin = await createAccount(orgId, 'OPERATOR_ADMIN');
        const clerk = await createAccount(orgId, 'GATE_CLERK');
        await createAccount(await createOrg('OPERATOR'), 'OPERATOR_ADMIN');

        const response = await api('get', '/team', admin);

        expect(response.status).toBe(200);
        expect(response.body.data.members).toHaveLength(2);
        expect(response.body.data.members).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ id: admin.id, role: 'OPERATOR_ADMIN' }),
                expect.objectContaining({ id: clerk.id, role: 'GATE_CLERK', emailVerified: true }),
            ]),
        );
    });

    it('detaches a removed member, keeps the user row and revokes every session', async () => {
        const orgId = await createOrg('OPERATOR');
        const admin = await createAccount(orgId, 'OPERATOR_ADMIN');
        const clerk = await createAccount(orgId, 'GATE_CLERK');
        const laptopSession = await issueRefreshToken(clerk.id);
        await issueRefreshToken(clerk.id);

        const removal = await api('delete', `/team/${clerk.id}`, admin);
        const detached = await prisma.user.findUniqueOrThrow({ where: { id: clerk.id } });
        const liveSessions = await prisma.refreshToken.count({
            where: { userId: clerk.id, revokedAt: null },
        });
        const refresh = await request(app)
            .post('/api/v1/auth/refresh')
            .set('Cookie', `rt=${laptopSession}`);
        // The access token itself is valid for another 15 minutes; membership is not.
        const oldToken = await api('get', '/facilities', clerk);

        expect(removal.status).toBe(204);
        expect(oldToken.status).toBe(401);
        expect(oldToken.body.error.code).toBe('UNAUTHENTICATED');
        expect(detached).toMatchObject({ email: clerk.email, organizationId: null, role: null });
        expect(liveSessions).toBe(0);
        expect(refresh.status).toBe(401);
    });

    it('refuses self-removal; two admins removing each other at once leave one admin', async () => {
        const orgId = await createOrg('CARRIER');
        const first = await createAccount(orgId, 'CARRIER_DISPATCHER');
        const second = await createAccount(orgId, 'CARRIER_DISPATCHER');

        const selfRemoval = await api('delete', `/team/${first.id}`, first);
        const [firstRemovesSecond, secondRemovesFirst] = await Promise.all([
            api('delete', `/team/${second.id}`, first),
            api('delete', `/team/${first.id}`, second),
        ]);
        const remaining = await prisma.user.count({ where: { organizationId: orgId } });
        const [winner, loser] = [firstRemovesSecond.status, secondRemovesFirst.status].sort();

        expect(selfRemoval.status).toBe(409);
        expect(winner).toBe(204);
        // 403 from the re-check under the lock, or 401 if the removal committed before sign-in.
        expect([401, 403]).toContain(loser);
        expect(remaining).toBe(1);
    });
});

describe('platform admin', () => {
    it('pages organizations newest first with a keyset cursor and filters', async () => {
        const platformAdmin = await createAccount(null, 'PLATFORM_ADMIN');
        const prefix = uniqueName();
        const carrierA = await createOrg('CARRIER', `${prefix} Alpha`);
        const carrierB = await createOrg('CARRIER', `${prefix} Beta`);
        const operator = await createOrg('OPERATOR', `${prefix} Gamma`);
        const newestFirst = [carrierA, carrierB, operator].sort().reverse();

        const list = (query: Record<string, string | number>) => {
            return api('get', '/admin/organizations', platformAdmin).query({ q: prefix, ...query });
        };
        const firstPage = await list({ limit: 2 });
        const secondPage = await list({ limit: 2, cursor: firstPage.body.data.nextCursor });
        const operatorsOnly = await list({ type: 'OPERATOR' });

        expect(firstPage.status).toBe(200);
        expect(idsOf(firstPage.body.data.items)).toEqual(newestFirst.slice(0, 2));
        expect(firstPage.body.data.nextCursor).toBe(newestFirst[1]);
        expect(idsOf(secondPage.body.data.items)).toEqual(newestFirst.slice(2));
        expect(secondPage.body.data.nextCursor).toBeNull();
        expect(idsOf(operatorsOnly.body.data.items)).toEqual([operator]);
    });

    it('suspends at once (sessions revoked, ent: cleared), then reactivates', async () => {
        const platformAdmin = await createAccount(null, 'PLATFORM_ADMIN');
        const orgId = await createOrg('OPERATOR');
        const admin = await createAccount(orgId, 'OPERATOR_ADMIN');
        const refreshToken = await issueRefreshToken(admin.id);
        const cacheKey = `ent:${orgId}`;
        const limits = { requestsPerMinute: 60, bookingHorizonDays: 7 };
        const activeEntry = { type: 'OPERATOR', status: 'ACTIVE', plan: 'FREE', limits };
        await redis.set(cacheKey, JSON.stringify(activeEntry), 'EX', 300);

        const setStatus = (id: string, status: string) => {
            return api('patch', `/admin/organizations/${id}`, platformAdmin).send({ status });
        };
        const beforeSuspension = await api('get', '/me', admin);
        const suspension = await setStatus(orgId, 'SUSPENDED');
        const cacheEntries = await redis.exists(cacheKey);
        const nextRequest = await api('get', '/me', admin);
        const refresh = await request(app)
            .post('/api/v1/auth/refresh')
            .set('Cookie', `rt=${refreshToken}`);
        const reactivation = await setStatus(orgId, 'ACTIVE');
        const afterReactivation = await api('get', '/me', admin);
        const unknownOrg = await setStatus(newId(), 'SUSPENDED');

        expect(beforeSuspension.status).toBe(200);
        expect(suspension.status).toBe(200);
        expect(suspension.body.data).toMatchObject({ id: orgId, status: 'SUSPENDED' });
        expect(cacheEntries).toBe(0);
        expect(nextRequest.status).toBe(403);
        expect(nextRequest.body.error.code).toBe('ORG_SUSPENDED');
        expect(refresh.status).toBe(401);
        expect(reactivation.body.data.status).toBe('ACTIVE');
        expect(afterReactivation.status).toBe(200);
        expect(unknownOrg.status).toBe(404);
    });
});
