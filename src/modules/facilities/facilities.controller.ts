import type { Request, Response } from 'express';

import type { ValidatedInput } from '../../http/validate.js';
import { getAuth, getCallerEntitlements, getCallerOrgId } from '../identity/auth.middleware.js';
import * as availabilityService from './availability.service.js';
import * as boardService from './board.service.js';
import * as facilitiesService from './facilities.service.js';
import type {
    AvailabilityQuery,
    BoardQuery,
    CreateDoorBody,
    CreateFacilityBody,
    DoorParams,
    FacilityLookupQuery,
    FacilityParams,
    UpdateDoorBody,
    UpdateFacilityBody,
} from './facilities.validation.js';

type UpdateFacilityInput = ValidatedInput<UpdateFacilityBody, unknown, FacilityParams>;
type LookupInput = ValidatedInput<unknown, FacilityLookupQuery>;
type FacilityInput = ValidatedInput<unknown, unknown, FacilityParams>;
type CreateDoorInput = ValidatedInput<CreateDoorBody, unknown, FacilityParams>;
type UpdateDoorInput = ValidatedInput<UpdateDoorBody, unknown, DoorParams>;
type AvailabilityInput = ValidatedInput<unknown, AvailabilityQuery, FacilityParams>;
type BoardInput = ValidatedInput<unknown, BoardQuery, FacilityParams>;

export const listFacilities = async (_req: Request, res: Response): Promise<void> => {
    const { orgId } = getAuth(res);

    const facilities = await facilitiesService.listFacilities(orgId);

    res.status(200).json({ success: true, data: facilities });
};

export const createFacility = async (_req: Request, res: Response): Promise<void> => {
    const operatorOrgId = getCallerOrgId(res);
    const { plan } = getCallerEntitlements(res);
    const { body } = res.locals.input as ValidatedInput<CreateFacilityBody>;

    const facility = await facilitiesService.createFacility(operatorOrgId, plan, body);

    res.status(201).json({ success: true, data: facility });
};

export const updateFacility = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { body, params } = res.locals.input as UpdateFacilityInput;

    const facility = await facilitiesService.updateFacility(auth, params.fid, body);

    res.status(200).json({ success: true, data: facility });
};

export const lookupFacility = async (_req: Request, res: Response): Promise<void> => {
    const { query } = res.locals.input as LookupInput;

    const facility = await facilitiesService.lookupFacility(query.code);

    res.status(200).json({ success: true, data: facility });
};

export const listDoors = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { params } = res.locals.input as FacilityInput;

    const doors = await facilitiesService.listDoors(auth, params.fid);

    res.status(200).json({ success: true, data: doors });
};

export const createDoor = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { plan } = getCallerEntitlements(res);
    const { body, params } = res.locals.input as CreateDoorInput;

    const door = await facilitiesService.createDoor(auth, plan, params.fid, body);

    res.status(201).json({ success: true, data: door });
};

export const updateDoor = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { plan } = getCallerEntitlements(res);
    const { body, params } = res.locals.input as UpdateDoorInput;

    const door = await facilitiesService.updateDoor(auth, plan, params, body);

    res.status(200).json({ success: true, data: door });
};

export const getAvailability = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { params, query } = res.locals.input as AvailabilityInput;

    const availability = await availabilityService.getAvailability(auth, params.fid, query);

    res.status(200).json({ success: true, data: availability });
};

export const getYardBoard = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { params, query } = res.locals.input as BoardInput;

    const board = await boardService.getYardBoard(auth, params.fid, query);

    res.status(200).json({ success: true, data: board });
};
