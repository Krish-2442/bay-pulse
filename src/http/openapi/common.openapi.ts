import { z } from 'zod';
import type { ZodOpenApiResponseObject } from 'zod-openapi';

import { ERROR_CODES } from '../../shared/app-error.js';

export const idSchema = z.uuid().meta({
    description: 'UUIDv7 identifier (time-ordered)',
    example: '019ad4c2-5e1a-7b3f-9c2d-4f8e6a1b2c3d',
});

export const timestampSchema = z.iso.datetime().meta({
    description: 'UTC instant in ISO 8601 format',
    example: '2026-12-02T09:30:00.000Z',
});

export const pageQuerySchema = z.strictObject({
    // Query values arrive as strings, so the limit is coerced before the range check.
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: idSchema.optional().meta({ description: 'The `nextCursor` of the previous page' }),
});

export const pageOf = <T extends z.ZodType>(item: T) => {
    return z.strictObject({
        items: z.array(item),
        nextCursor: idSchema.nullable().meta({ description: 'Null on the last page' }),
    });
};

export const successEnvelope = <T extends z.ZodType>(data: T) => {
    return z.strictObject({
        success: z.literal(true),
        data,
    });
};

export const errorEnvelopeSchema = z
    .strictObject({
        success: z.literal(false),
        error: z.strictObject({
            code: z.enum(ERROR_CODES),
            message: z.string(),
            details: z.unknown().optional(),
            requestId: z.string().meta({ description: 'Echoes the `X-Request-ID` header' }),
        }),
    })
    .meta({ id: 'ErrorEnvelope', description: 'Every non-2xx JSON response uses this shape' });

export const validationIssueSchema = z
    .strictObject({
        location: z.enum(['params', 'query', 'body']),
        path: z.string().meta({ description: 'Dot-separated path; empty for the whole part' }),
        code: z.string().meta({ example: 'invalid_format' }),
        message: z.string(),
    })
    .meta({ id: 'ValidationIssue' });

export const validationErrorEnvelopeSchema = z
    .strictObject({
        success: z.literal(false),
        error: z.strictObject({
            code: z.literal('VALIDATION_FAILED'),
            message: z.string(),
            details: z.strictObject({ issues: z.array(validationIssueSchema) }),
            requestId: z.string(),
        }),
    })
    .meta({ id: 'ValidationErrorEnvelope' });

const errorResponse = (id: string, description: string): ZodOpenApiResponseObject => {
    return {
        id,
        description,
        content: { 'application/json': { schema: errorEnvelopeSchema } },
    };
};

export const errorResponses = {
    validationFailed: {
        id: 'ValidationFailed',
        description: 'Params, query or body failed schema validation (`VALIDATION_FAILED`)',
        content: { 'application/json': { schema: validationErrorEnvelopeSchema } },
    },
    unauthenticated: errorResponse(
        'Unauthenticated',
        'Missing, expired or invalid credentials (`UNAUTHENTICATED`)',
    ),
    forbidden: errorResponse(
        'Forbidden',
        'Role not allowed, or the organization is suspended (`FORBIDDEN`, `ORG_SUSPENDED`)',
    ),
    notFound: errorResponse(
        'NotFound',
        'The resource does not exist or belongs to another tenant (`NOT_FOUND`)',
    ),
    conflict: errorResponse(
        'Conflict',
        'The resource is not in a state that allows this action (`INVALID_STATE`)',
    ),
    rateLimited: {
        ...errorResponse('RateLimited', 'Too many requests in the window (`RATE_LIMITED`)'),
        headers: z.object({
            'Retry-After': z.string().meta({ description: 'Seconds until a request is accepted' }),
        }),
    },
} satisfies Record<string, ZodOpenApiResponseObject>;
