import type { Request, Response } from 'express';

import type { ValidatedInput } from '../../http/validate.js';
import { getAuth } from './auth.middleware.js';
import type {
    AcceptInvitationBody,
    AdminOrganizationsQuery,
    CreateInvitationBody,
    CreateOrganizationBody,
    OrganizationParams,
    TeamMemberParams,
    UpdateOrganizationStatusBody,
} from './identity.validation.js';
import * as orgsService from './orgs.service.js';
import {
    createQueueSession,
    QUEUE_SESSION_COOKIE,
    QUEUE_SESSION_COOKIE_OPTIONS,
} from './queue-session.js';

type RemoveMemberInput = ValidatedInput<unknown, unknown, TeamMemberParams>;
type ListOrganizationsInput = ValidatedInput<unknown, AdminOrganizationsQuery>;
type UpdateStatusInput = ValidatedInput<UpdateOrganizationStatusBody, unknown, OrganizationParams>;

export const createOrganization = async (_req: Request, res: Response): Promise<void> => {
    const { userId } = getAuth(res);
    const { body } = res.locals.input as ValidatedInput<CreateOrganizationBody>;

    const user = await orgsService.createOrganization(userId, body);

    res.status(201).json({ success: true, data: user });
};

export const createInvitation = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { body } = res.locals.input as ValidatedInput<CreateInvitationBody>;

    const invitation = await orgsService.createInvitation(auth, body);

    res.status(201).json({ success: true, data: invitation });
};

export const acceptInvitation = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { body } = res.locals.input as ValidatedInput<AcceptInvitationBody>;

    const user = await orgsService.acceptInvitation(auth, body);

    res.status(200).json({ success: true, data: user });
};

export const listTeam = async (_req: Request, res: Response): Promise<void> => {
    const team = await orgsService.listTeam(getAuth(res));

    res.status(200).json({ success: true, data: team });
};

export const removeTeamMember = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { params } = res.locals.input as RemoveMemberInput;

    await orgsService.removeTeamMember(auth, params.userId);

    res.status(204).end();
};

export const listOrganizations = async (_req: Request, res: Response): Promise<void> => {
    const { query } = res.locals.input as ListOrganizationsInput;

    const page = await orgsService.listOrganizations(query);

    res.status(200).json({ success: true, data: page });
};

export const updateOrganizationStatus = async (_req: Request, res: Response): Promise<void> => {
    const { body, params } = res.locals.input as UpdateStatusInput;

    const organization = await orgsService.updateOrganizationStatus(params.id, body.status);

    res.status(200).json({ success: true, data: organization });
};

export const openQueueSession = async (_req: Request, res: Response): Promise<void> => {
    const { userId } = getAuth(res);

    const token = await createQueueSession(userId);

    res.cookie(QUEUE_SESSION_COOKIE, token, QUEUE_SESSION_COOKIE_OPTIONS);
    res.status(204).end();
};
