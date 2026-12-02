import express, { type Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { errorHandler } from '../../src/http/error-handler.js';
import { validationErrorEnvelopeSchema } from '../../src/http/openapi/common.openapi.js';
import { requestId } from '../../src/http/request-id.js';
import { validate } from '../../src/http/validate.js';

const FACILITY_ID = '019ad4c2-5e1a-7b3f-9c2d-4f8e6a1b2c3d';

const doorSchemas = {
    params: z.strictObject({ facilityId: z.uuid() }),
    query: z.strictObject({ limit: z.coerce.number().int().min(1).max(50).default(10) }),
    body: z.strictObject({ code: z.string().trim().min(1).max(10) }),
};

const buildApp = (): Express => {
    const app = express();

    app.use(requestId);
    app.use(express.json());

    app.post('/facilities/:facilityId/doors', validate(doorSchemas), (req, res) => {
        res.json({ input: res.locals.input, rawQuery: req.query });
    });

    app.use(errorHandler);

    return app;
};

describe('validate middleware', () => {
    it('stores parsed values on res.locals.input and leaves req.query raw', async () => {
        const response = await request(buildApp())
            .post(`/facilities/${FACILITY_ID}/doors?limit=5`)
            .send({ code: '  D13 ' });

        expect(response.status).toBe(200);
        expect(response.body.input).toEqual({
            params: { facilityId: FACILITY_ID },
            query: { limit: 5 },
            body: { code: 'D13' },
        });
        expect(response.body.rawQuery).toEqual({ limit: '5' });
    });

    it('reports every invalid part in one documented VALIDATION_FAILED envelope', async () => {
        const response = await request(buildApp())
            .post('/facilities/not-a-uuid/doors?limit=0')
            .send({ code: 'D13', isActive: false });

        expect(response.status).toBe(400);

        const envelope = validationErrorEnvelopeSchema.parse(response.body);
        const locations = envelope.error.details.issues.map((issue) => issue.location);

        expect(locations).toEqual(['params', 'query', 'body']);
        expect(envelope.error.details.issues[2]?.code).toBe('unrecognized_keys');
        expect(envelope.error.requestId).toBe(response.headers['x-request-id']);
    });

    it('rejects a request that has no JSON body when the route requires one', async () => {
        const response = await request(buildApp()).post(`/facilities/${FACILITY_ID}/doors`);

        expect(response.status).toBe(400);
        expect(response.body.error.details.issues).toEqual([
            {
                location: 'body',
                path: '',
                code: 'invalid_type',
                message: 'Invalid input: expected object, received undefined',
            },
        ]);
    });
});
