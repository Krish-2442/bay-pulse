import type { Request, Response } from 'express';

import type { ValidatedInput } from '../../http/validate.js';
import type { FacilityParams } from '../facilities/facilities.validation.js';
import { getAuth, getCallerOrgId } from '../identity/auth.middleware.js';
import * as appointmentsService from './appointments.service.js';
import type {
    AppointmentParams,
    CancelBody,
    CarrierSearchQuery,
    CreateAppointmentBody,
    CreateWalkInBody,
    ListAppointmentsQuery,
    RescheduleBody,
} from './appointments.validation.js';
import * as bookingService from './booking.service.js';

type BookInput = ValidatedInput<CreateAppointmentBody, unknown, FacilityParams>;
type WalkInInput = ValidatedInput<CreateWalkInBody, unknown, FacilityParams>;
type RescheduleInput = ValidatedInput<RescheduleBody, unknown, AppointmentParams>;
type CancelInput = ValidatedInput<CancelBody, unknown, AppointmentParams>;
type AppointmentInput = ValidatedInput<unknown, unknown, AppointmentParams>;
type EventsInput = ValidatedInput<unknown, appointmentsService.PageQuery, AppointmentParams>;

export const bookAppointment = async (_req: Request, res: Response): Promise<void> => {
    const { userId } = getAuth(res);
    const carrierOrgId = getCallerOrgId(res);
    const { body, params } = res.locals.input as BookInput;

    const appointment = await bookingService.bookAppointment(
        userId,
        carrierOrgId,
        params.fid,
        body,
    );

    res.status(201).json({ success: true, data: appointment });
};

export const createWalkIn = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { body, params } = res.locals.input as WalkInInput;

    const appointment = await bookingService.createWalkIn(auth, params.fid, body);

    res.status(201).json({ success: true, data: appointment });
};

export const rescheduleAppointment = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { body, params } = res.locals.input as RescheduleInput;

    const appointment = await bookingService.rescheduleAppointment(auth, params.id, body);

    res.status(200).json({ success: true, data: appointment });
};

export const cancelAppointment = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { body, params } = res.locals.input as CancelInput;

    const appointment = await bookingService.cancelAppointment(auth, params.id, body);

    res.status(200).json({ success: true, data: appointment });
};

export const listAppointments = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { query } = res.locals.input as ValidatedInput<unknown, ListAppointmentsQuery>;

    const page = await appointmentsService.listAppointments(auth, query);

    res.status(200).json({ success: true, data: page });
};

export const getAppointment = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { params } = res.locals.input as AppointmentInput;

    const appointment = await appointmentsService.getAppointment(auth, params.id);

    res.status(200).json({ success: true, data: appointment });
};

export const listAppointmentEvents = async (_req: Request, res: Response): Promise<void> => {
    const auth = getAuth(res);
    const { params, query } = res.locals.input as EventsInput;

    const page = await appointmentsService.listAppointmentEvents(auth, params.id, query);

    res.status(200).json({ success: true, data: page });
};

export const searchCarriers = async (_req: Request, res: Response): Promise<void> => {
    const { query } = res.locals.input as ValidatedInput<unknown, CarrierSearchQuery>;

    const carriers = await appointmentsService.searchCarriers(query);

    res.status(200).json({ success: true, data: carriers });
};
