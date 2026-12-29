import { z } from 'zod';

import { OrgStatus, OrgType, UserRole } from '../../generated/prisma/enums.js';
import type { ValidationIssue } from '../../http/validate.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { withTx, type Tx } from '../../infra/db/tx.js';
import { acceptInvitationUrl } from '../../infra/mail/email-links.js';
import { sendMail } from '../../infra/mail/mailer.js';
import { redis } from '../../infra/redis/redis-client.js';
import { AppError, resourceNotFound } from '../../shared/app-error.js';
import { newId } from '../../shared/ids.js';
import { createLogger } from '../../shared/logger.js';
import { getEntitlements, invalidateEntitlements } from '../billing/entitlements.service.js';
import { getCurrentUser } from './auth.service.js';
import type {
    AcceptInvitationBody,
    AdminOrganization,
    AdminOrganizationPage,
    AdminOrganizationsQuery,
    CreateInvitationBody,
    CreateOrganizationBody,
    CurrentUser,
    Invitation,
    Organization,
    Team,
    TeamMember,
} from './identity.validation.js';
import { newOpaqueToken, sha256Hex, type AccessClaims } from './token.service.js';

interface MemberRow {
    id: string;
    email: string;
    role: UserRole | null;
}

interface OrganizationRow {
    id: string;
    name: string;
    type: OrgType;
    status: OrgStatus;
    createdAt: Date;
}

const INVITE_TTL_SECONDS = 7 * 24 * 60 * 60;

const storedInvitationSchema = z.object({
    organizationId: z.uuid(),
    email: z.string(),
    role: z.enum(UserRole),
    inviterUserId: z.uuid(),
});

type StoredInvitation = z.infer<typeof storedInvitationSchema>;

const logger = createLogger('organizations');

const invitationKey = (token: string): string => `invite:${sha256Hex(token)}`;

/** Points at the one invitation that still works for an address in an organization. */
export const latestInvitationKey = (orgId: string, email: string): string => {
    return `invite_latest:${orgId}:${sha256Hex(email.toLowerCase())}`;
};

const roleNotAllowed = (): AppError => {
    return new AppError('FORBIDDEN', 'Your role does not allow this action', 403);
};

const orgSuspended = (): AppError => {
    return new AppError('ORG_SUSPENDED', 'Your organization is suspended', 403);
};

const alreadyInOrganization = (): AppError => {
    const message = 'This account already belongs to an organization or holds a platform role';
    return new AppError('INVALID_STATE', message, 409);
};

const invalidInvitation = (): AppError => {
    const issue: ValidationIssue = {
        location: 'body',
        path: 'token',
        code: 'invalid_token',
        message: 'Invitation is invalid, already used or expired',
    };

    return new AppError('VALIDATION_FAILED', issue.message, 400, { issues: [issue] });
};

const roleNotInOrganization = (type: OrgType): AppError => {
    const message = `Role not available in ${type.toLowerCase()} organizations`;
    const issue: ValidationIssue = {
        location: 'body',
        path: 'role',
        code: 'invalid_role',
        message,
    };

    return new AppError('VALIDATION_FAILED', message, 400, { issues: [issue] });
};

const adminRoleFor = (type: OrgType): UserRole => {
    if (type === OrgType.OPERATOR) {
        return UserRole.OPERATOR_ADMIN;
    }

    return UserRole.CARRIER_DISPATCHER;
};

const rolesFor = (type: OrgType): UserRole[] => {
    if (type === OrgType.OPERATOR) {
        return [UserRole.OPERATOR_ADMIN, UserRole.GATE_CLERK];
    }

    return [UserRole.CARRIER_DISPATCHER];
};

const isAdminRole = (role: UserRole | null): boolean => {
    return role === UserRole.OPERATOR_ADMIN || role === UserRole.CARRIER_DISPATCHER;
};

// requireRole lets only organization roles through, and their tokens always carry an org id.
const organizationOf = (auth: AccessClaims): string => {
    if (auth.orgId === null) {
        throw roleNotAllowed();
    }

    return auth.orgId;
};

/**
 * Current status of an organization, or null if it does not exist. Reads the `ent:{orgId}`
 * cache-aside entry, so a miss, a malformed entry or an unreachable Redis falls back to
 * PostgreSQL, the source of truth, and a Redis outage never locks users out.
 */
export const readOrgStatus = async (orgId: string): Promise<OrgStatus | null> => {
    const entitlements = await getEntitlements(orgId);
    return entitlements?.status ?? null;
};

/**
 * Guarded transition: only an account with no organization and no role (still onboarding) can
 * join one. Of two concurrent requests, the second waits on the row lock, re-checks the WHERE
 * clause against the committed row and updates nothing.
 */
const joinOrganization = async (
    tx: Tx,
    userId: string,
    orgId: string,
    role: UserRole,
): Promise<void> => {
    const updated = await tx.$executeRaw`
        UPDATE users SET organization_id = ${orgId}::uuid, role = ${role}::user_role
        WHERE id = ${userId}::uuid AND organization_id IS NULL AND role IS NULL
    `;

    if (updated === 0) {
        throw alreadyInOrganization();
    }
};

/** Onboarding: the creator becomes the organization's admin (operator) or dispatcher (carrier). */
export const createOrganization = async (
    userId: string,
    input: CreateOrganizationBody,
): Promise<CurrentUser> => {
    await withTx(async (tx) => {
        const orgId = newId();

        await tx.organization.create({ data: { id: orgId, type: input.type, name: input.name } });
        // A failed join throws, which rolls the new organization back with it.
        await joinOrganization(tx, userId, orgId, adminRoleFor(input.type));
    });

    return getCurrentUser(userId);
};

export const createInvitation = async (
    auth: AccessClaims,
    input: CreateInvitationBody,
): Promise<Invitation> => {
    // Read from PostgreSQL, not the token: the inviter may have been removed minutes ago.
    const inviter = await getCurrentUser(auth.userId);
    const organization = inviter.organization;

    if (organization === null || inviter.role !== adminRoleFor(organization.type)) {
        throw roleNotAllowed();
    }

    if (!rolesFor(organization.type).includes(input.role)) {
        throw roleNotInOrganization(organization.type);
    }

    // Only the SHA-256 of the token is stored, so a Redis dump never yields a working invitation.
    const token = newOpaqueToken();
    const key = invitationKey(token);
    const latestKey = latestInvitationKey(organization.id, input.email);
    const stored: StoredInvitation = {
        organizationId: organization.id,
        email: input.email,
        role: input.role,
        inviterUserId: inviter.id,
    };

    // Moving the pointer retires every earlier invitation to this address in the same step.
    await redis
        .multi()
        .set(key, JSON.stringify(stored), 'EX', INVITE_TTL_SECONDS)
        .set(latestKey, key, 'EX', INVITE_TTL_SECONDS)
        .exec();

    await sendMail({
        template: 'invitation',
        to: input.email,
        data: {
            organizationName: organization.name,
            inviterName: inviter.displayName,
            role: input.role,
            acceptUrl: acceptInvitationUrl(token),
        },
    });

    const expiresAt = new Date(Date.now() + INVITE_TTL_SECONDS * 1000).toISOString();
    return { email: input.email, role: input.role, expiresAt };
};

const peekInvitation = async (key: string): Promise<StoredInvitation> => {
    const stored = await redis.get(key);

    if (stored === null) {
        throw invalidInvitation();
    }

    // Invitations written before the inviter was recorded cannot be checked, so they are refused.
    const invitation = storedInvitationSchema.safeParse(JSON.parse(stored));

    if (!invitation.success) {
        throw invalidInvitation();
    }

    return invitation.data;
};

/** Run under the organization row lock, so a removal cannot slip in before the join commits. */
const assertInviterIsAdmin = async (tx: Tx, invitation: StoredInvitation): Promise<void> => {
    const inviter = await tx.user.findUnique({
        where: { id: invitation.inviterUserId },
        select: { organizationId: true, role: true },
    });

    if (inviter?.organizationId !== invitation.organizationId || !isAdminRole(inviter.role)) {
        throw invalidInvitation();
    }
};

/** Best effort after a commit: the user has joined or left, and the pointer expires by itself. */
const retireInvitation = async (orgId: string, email: string): Promise<void> => {
    try {
        await redis.del(latestInvitationKey(orgId, email));
    } catch (error) {
        logger.error({ err: error, orgId }, 'Invitation pointer not removed');
    }
};

/**
 * Joins the inviting organization. The checks on the caller run before the invitation is consumed,
 * so opening the link while signed in to the wrong account does not burn it.
 */
export const acceptInvitation = async (
    auth: AccessClaims,
    input: AcceptInvitationBody,
): Promise<CurrentUser> => {
    const key = invitationKey(input.token);
    const invitation = await peekInvitation(key);
    const user = await getCurrentUser(auth.userId);

    // An invitation belongs to one address; only a verified account proves it owns that address.
    if (!user.emailVerified || user.email !== invitation.email) {
        const message = 'This invitation was sent to a different email address';
        throw new AppError('FORBIDDEN', message, 403);
    }

    if (user.organization !== null || user.role !== null) {
        throw alreadyInOrganization();
    }

    // Only the newest invitation works; a removal deletes the pointer and leaves none.
    const latest = await redis.get(
        latestInvitationKey(invitation.organizationId, invitation.email),
    );

    if (latest !== key) {
        throw invalidInvitation();
    }

    const status = await readOrgStatus(invitation.organizationId);

    if (status === null) {
        throw invalidInvitation();
    }

    if (status === OrgStatus.SUSPENDED) {
        throw orgSuspended();
    }

    // GETDEL claims the invitation atomically: of two concurrent accepts, exactly one gets it.
    const claimed = await redis.getdel(key);

    if (claimed === null) {
        throw invalidInvitation();
    }

    await withTx(async (tx, lock) => {
        await lock('organizations', [invitation.organizationId]);
        await assertInviterIsAdmin(tx, invitation);
        await joinOrganization(tx, auth.userId, invitation.organizationId, invitation.role);
    });
    await retireInvitation(invitation.organizationId, invitation.email);

    return getCurrentUser(auth.userId);
};

export const listTeam = async (auth: AccessClaims): Promise<Team> => {
    const users = await prisma.user.findMany({
        where: { organizationId: organizationOf(auth) },
        // UUIDv7 ids sort by account creation time, which keeps the order stable.
        orderBy: { id: 'asc' },
        select: {
            id: true,
            email: true,
            displayName: true,
            role: true,
            emailVerifiedAt: true,
            createdAt: true,
        },
    });

    const members: TeamMember[] = [];

    for (const user of users) {
        // The users CHECK constraint gives every organization member a role; this narrows it.
        if (user.role === null) {
            continue;
        }

        members.push({
            id: user.id,
            email: user.email,
            displayName: user.displayName,
            role: user.role,
            emailVerified: user.emailVerifiedAt !== null,
            createdAt: user.createdAt.toISOString(),
        });
    }

    return { members };
};

/**
 * Detaches a member: organization and role go back to null (onboarding), the user row and every
 * appointment event that names it stay, all of the member's sessions are revoked, and a leftover
 * invitation can no longer bring the member back.
 */
export const removeTeamMember = async (auth: AccessClaims, memberId: string): Promise<void> => {
    const orgId = organizationOf(auth);

    if (memberId === auth.userId) {
        throw new AppError('INVALID_STATE', 'You cannot remove yourself; ask another admin', 409);
    }

    const memberEmail = await withTx(async (tx, lock) => {
        // The organization row serializes membership changes, so two admins removing each other
        // at the same moment run one after the other instead of both succeeding.
        await lock('organizations', [orgId]);

        const rows: MemberRow[] = await tx.user.findMany({
            where: { id: { in: [auth.userId, memberId] }, organizationId: orgId },
            select: { id: true, email: true, role: true },
        });
        const caller = rows.find((row) => row.id === auth.userId);
        const member = rows.find((row) => row.id === memberId);

        // Re-checked under the lock: the access token may predate the caller's own removal.
        if (caller === undefined || !isAdminRole(caller.role)) {
            throw roleNotAllowed();
        }

        if (member === undefined) {
            throw resourceNotFound();
        }

        // The caller is an admin, stays in the organization and is not the member being removed,
        // so the organization can never be left without an admin.
        await tx.$executeRaw`
            UPDATE users SET organization_id = NULL, role = NULL WHERE id = ${memberId}::uuid
        `;
        await tx.$executeRaw`
            UPDATE refresh_tokens SET revoked_at = now()
            WHERE user_id = ${memberId}::uuid AND revoked_at IS NULL
        `;

        return member.email;
    });

    await retireInvitation(orgId, memberEmail);
};

const toAdminOrganization = (row: OrganizationRow): AdminOrganization => {
    return {
        id: row.id,
        name: row.name,
        type: row.type,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
    };
};

/** Every organization, newest first, one keyset page at a time. */
export const listOrganizations = async (
    query: AdminOrganizationsQuery,
): Promise<AdminOrganizationPage> => {
    const rows = await prisma.organization.findMany({
        where: {
            type: query.type,
            status: query.status,
            name: query.q === undefined ? undefined : { contains: query.q, mode: 'insensitive' },
            // UUIDv7 ids sort by creation time, so the last id of a page is a stable cursor.
            id: query.cursor === undefined ? undefined : { lt: query.cursor },
        },
        orderBy: { id: 'desc' },
        // One extra row reveals whether another page exists without a COUNT query.
        take: query.limit + 1,
        select: { id: true, name: true, type: true, status: true, createdAt: true },
    });

    const page = rows.slice(0, query.limit);
    const lastRow = page.at(-1);
    const hasMore = rows.length > query.limit;

    return {
        items: page.map(toAdminOrganization),
        nextCursor: hasMore && lastRow !== undefined ? lastRow.id : null,
    };
};

/**
 * Suspends or reactivates an organization. Suspension also revokes every member's refresh
 * tokens; login and refresh already refuse suspended organizations, so no new session can start.
 */
export const updateOrganizationStatus = async (
    orgId: string,
    status: OrgStatus,
): Promise<Organization> => {
    const organization = await withTx(async (tx, lock) => {
        const locked = await lock('organizations', [orgId]);

        if (locked.length === 0) {
            throw resourceNotFound();
        }

        const updated = await tx.organization.update({
            where: { id: orgId },
            data: { status },
            select: { id: true, name: true, type: true, status: true },
        });

        if (status === OrgStatus.SUSPENDED) {
            await tx.$executeRaw`
                UPDATE refresh_tokens SET revoked_at = now()
                WHERE revoked_at IS NULL
                  AND user_id IN (SELECT id FROM users WHERE organization_id = ${orgId}::uuid)
            `;
        }

        return updated;
    });

    // After the commit, never before: a request that re-cached the old status between a delete
    // and the commit would otherwise keep serving it for the full TTL.
    await invalidateEntitlements(orgId);
    return organization;
};
