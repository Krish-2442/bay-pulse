import type { Request, Response } from 'express';

import type { ValidatedInput } from '../../http/validate.js';
import type { FacilityParams } from '../facilities/facilities.validation.js';
import { getAuth } from '../identity/auth.middleware.js';
import * as streamService from './stream.service.js';
import type { StreamQuery, StreamTicketBody } from './stream.validation.js';

type FacilityStreamInput = ValidatedInput<unknown, StreamQuery, FacilityParams>;
type OrgStreamInput = ValidatedInput<unknown, StreamQuery>;

export const issueTicket = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { body } = res.locals.input as ValidatedInput<StreamTicketBody>;

    const ticket = await streamService.issueTicket(auth, body);

    res.status(201).json({ success: true, data: ticket });
};

// The stream handlers resolve once the stream is open; the response stays open until it ends.
export const streamYard = async (_req: Request, res: Response): Promise<void> => {
    const { params, query } = res.locals.input as FacilityStreamInput;

    await streamService.openStream(res, { kind: 'yard', facilityId: params.fid }, query.ticket);
};

export const streamAvailability = async (_req: Request, res: Response): Promise<void> => {
    const { params, query } = res.locals.input as FacilityStreamInput;
    const route: streamService.StreamRoute = { kind: 'availability', facilityId: params.fid };

    await streamService.openStream(res, route, query.ticket);
};

export const streamOrg = async (_req: Request, res: Response): Promise<void> => {
    const { query } = res.locals.input as OrgStreamInput;

    await streamService.openStream(res, { kind: 'org' }, query.ticket);
};
