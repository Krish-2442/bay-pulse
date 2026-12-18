import { z } from 'zod';
import type { ZodOpenApiRequestBodyObject, ZodOpenApiResponseObject } from 'zod-openapi';

import { ERROR_CODES } from '../../shared/app-error.js';

export const idSchema = z.uuid().meta({
    description: 'UUIDv7 identifier (time-ordered)',
    example: '019ad4c2-5e1a-7b3f-9c2d-4f8e6a1b2c3d',
});

export const timestampSchema = z.iso.datetime().meta({
    description: 'UTC instant in ISO 8601 format',
    example: '2026-12-02T09:30:00.000Z',
});

export const localDateSchema = z.iso.date().meta({
    description: 'Facility-local calendar date (YYYY-MM-DD)',
    example: '2026-12-09',
});

interface DateRange {
    from?: string;
    to?: string;
}

// ISO dates (YYYY-MM-DD) sort correctly as plain strings, so no date parsing is needed.
export const isOrderedRange = (value: DateRange): boolean => {
    if (value.from === undefined || value.to === undefined) {
        return true;
    }

    return value.from <= value.to;
};

export const dateRangeRule = { path: ['to'], error: 'to must be on or after from' };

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

export const downloadLinkSchema = z
    .strictObject({
        url: z.url().meta({ description: 'Presigned PDF download link' }),
        expiresIn: z.int().meta({ description: 'Seconds the link stays valid', example: 900 }),
    })
    .meta({ id: 'DownloadLink' });

export const documentPendingSchema = z
    .strictObject({
        status: z.literal('GENERATING'),
    })
    .meta({
        id: 'DocumentPending',
        description: 'The PDF is still being generated; retry shortly',
    });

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

export const rateLimitHeaders = z.object({
    'RateLimit-Limit': z.string().meta({ description: 'Requests allowed per 60-second window' }),
    'RateLimit-Remaining': z.string().meta({ description: 'Requests left in the current window' }),
});

export const idempotentSuccessHeaders = rateLimitHeaders.extend({
    'Idempotent-Replayed': z
        .literal('true')
        .optional()
        .meta({ description: 'Present when this is the stored response of an earlier request' }),
});

// Same rule the idempotency middleware enforces: long enough to rule out accidental reuse.
export const idempotencyKeyHeaderSchema = z.object({
    'Idempotency-Key': z
        .string()
        .regex(/^[A-Za-z0-9_-]{16,128}$/)
        .meta({
            description:
                'Client-generated key (a UUID works). Retrying with the same key and body ' +
                'replays the first response for 24 hours instead of acting twice.',
            example: '0b9f6c1e-3d4a-4c7e-9a51-2f6d8e7b4c10',
        }),
});

const retryAfterHeaders = z.object({
    'Retry-After': z.string().meta({ description: 'Seconds until a request is accepted' }),
});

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
        headers: retryAfterHeaders.extend(rateLimitHeaders.shape),
    },
    paymentRequired: errorResponse(
        'PaymentRequired',
        'The operator plan does not allow this (`PLAN_LIMIT_REACHED`, `PRO_PLAN_REQUIRED`)',
    ),
    dependencyUnavailable: errorResponse(
        'DependencyUnavailable',
        'PostgreSQL or Redis is unreachable; safe to retry later (`DEPENDENCY_UNAVAILABLE`)',
    ),
} satisfies Record<string, ZodOpenApiResponseObject>;

// Every signed-in route runs requireAuth and the Redis limiter, so all of them can answer these.
export const signedInErrorResponses = {
    '401': errorResponses.unauthenticated,
    '403': errorResponses.forbidden,
    '429': errorResponses.rateLimited,
    '503': errorResponses.dependencyUnavailable,
};

export const bearerAuth = [{ bearerAuth: [] }];

export const jsonRequestBody = (schema: z.ZodType): ZodOpenApiRequestBodyObject => {
    return {
        required: true,
        content: { 'application/json': { schema } },
    };
};

export const jsonResponse = (description: string, data: z.ZodType): ZodOpenApiResponseObject => {
    return {
        description,
        headers: rateLimitHeaders,
        content: { 'application/json': { schema: successEnvelope(data) } },
    };
};

export const idempotentJsonResponse = (
    description: string,
    data: z.ZodType,
): ZodOpenApiResponseObject => {
    return {
        description,
        headers: idempotentSuccessHeaders,
        content: { 'application/json': { schema: successEnvelope(data) } },
    };
};

// Route-specific error list: one status code often covers several error codes.
export const routeError = (description: string): ZodOpenApiResponseObject => {
    return {
        description,
        content: { 'application/json': { schema: errorEnvelopeSchema } },
    };
};

// A 409 on an idempotent route may be REQUEST_IN_PROGRESS, which carries Retry-After: 1.
export const idempotentConflict = (description: string): ZodOpenApiResponseObject => {
    return {
        description: `${description}, or \`REQUEST_IN_PROGRESS\` while the same key still runs`,
        headers: retryAfterHeaders,
        content: { 'application/json': { schema: errorEnvelopeSchema } },
    };
};

export const idempotentUnprocessable = (description: string): ZodOpenApiResponseObject => {
    return {
        description: `${description}, or \`IDEMPOTENCY_KEY_REUSED\` (same key, different body)`,
        content: { 'application/json': { schema: errorEnvelopeSchema } },
    };
};

// For idempotent writes whose only 409 and 422 answers come from the idempotency middleware.
export const requestInProgress: ZodOpenApiResponseObject = {
    description: '`REQUEST_IN_PROGRESS` while a request with the same key still runs',
    headers: retryAfterHeaders,
    content: { 'application/json': { schema: errorEnvelopeSchema } },
};

export const idempotencyKeyReused = routeError(
    'The same `Idempotency-Key` was sent with a different body (`IDEMPOTENCY_KEY_REUSED`)',
);
