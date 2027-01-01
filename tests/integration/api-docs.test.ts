import request from 'supertest';
import { describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { SCALAR_BUNDLE_URL } from '../../src/http/openapi-document.js';
import { errorEnvelopeSchema } from '../../src/http/openapi/common.openapi.js';
import { ERROR_CODES } from '../../src/shared/app-error.js';
import { createLogger } from '../../src/shared/logger.js';

type JsonObject = Record<string, unknown>;

interface DocumentedOperation {
    path: string;
    operation: JsonObject;
}

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const OPERATIONS_TAGS = [
    'Facilities',
    'Availability',
    'Appointments',
    'Yard',
    'Ledger',
    'Payments',
    'Billing',
];
const SIGNED_IN_ERRORS = ['401', '403', '429', '503'];

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

const isObject = (value: unknown): value is JsonObject => {
    return typeof value === 'object' && value !== null;
};

const collectRefs = (node: unknown, refs: string[]): string[] => {
    if (!isObject(node)) {
        return refs;
    }

    for (const [key, value] of Object.entries(node)) {
        if (key === '$ref' && typeof value === 'string') {
            refs.push(value);
        } else {
            collectRefs(value, refs);
        }
    }

    return refs;
};

const resolvePointer = (document: JsonObject, ref: string): unknown => {
    let node: unknown = document;

    for (const segment of ref.replace(/^#\//, '').split('/')) {
        node = isObject(node) ? node[segment] : undefined;
    }

    return node;
};

const listOperations = (document: JsonObject): DocumentedOperation[] => {
    const operations: DocumentedOperation[] = [];

    for (const [path, pathItem] of Object.entries(document.paths as JsonObject)) {
        for (const method of HTTP_METHODS) {
            const operation = (pathItem as JsonObject)[method];

            if (isObject(operation)) {
                operations.push({ path, operation });
            }
        }
    }

    return operations;
};

const findOperation = (document: JsonObject, operationId: string): JsonObject => {
    const match = listOperations(document).find(
        ({ operation }) => operation.operationId === operationId,
    );

    if (match === undefined) {
        throw new Error(`${operationId} is not documented`);
    }

    return match.operation;
};

const readResponses = (document: JsonObject, operationId: string): JsonObject => {
    return findOperation(document, operationId).responses as JsonObject;
};

// The `data` member of a `{ success, data }` envelope inside one documented response.
const readEnvelopeData = (response: unknown): unknown => {
    const content = (response as JsonObject).content as JsonObject;
    const schema = (content['application/json'] as JsonObject).schema as JsonObject;

    return (schema.properties as JsonObject).data;
};

const collectPaiseFields = (node: unknown, found: unknown[]): unknown[] => {
    if (!isObject(node)) {
        return found;
    }

    if (isObject(node.properties)) {
        for (const [name, schema] of Object.entries(node.properties)) {
            if (name.endsWith('Paise')) {
                found.push(schema);
            }
        }
    }

    for (const value of Object.values(node)) {
        collectPaiseFields(value, found);
    }

    return found;
};

// A nullable integer is documented as anyOf [integer, null], and named schemas sit behind a $ref.
const isIntegerSchema = (document: JsonObject, schema: unknown): boolean => {
    if (!isObject(schema)) {
        return false;
    }

    if (typeof schema.$ref === 'string') {
        return isIntegerSchema(document, resolvePointer(document, schema.$ref));
    }

    if (schema.type === 'integer') {
        return true;
    }

    const variants: unknown[] = Array.isArray(schema.anyOf) ? schema.anyOf : [];
    return variants.some((variant) => isIntegerSchema(document, variant));
};

const readScriptSrc = (header: string | undefined): string => {
    const directive = (header ?? '').split(';').find((part) => part.startsWith('script-src '));
    return directive ?? '';
};

describe('GET /api/openapi.json', () => {
    it('serves an OpenAPI 3.1 document with one unique id per operation', async () => {
        const response = await request(app).get('/api/openapi.json');
        const operations = listOperations(response.body);
        const operationIds = operations.map(({ operation }) => operation.operationId);

        expect(response.status).toBe(200);
        expect(response.headers['cache-control']).toBe('no-cache');
        expect(response.body.openapi).toBe('3.1.0');
        expect(response.body.servers).toEqual([{ url: '/', description: 'This server' }]);
        expect(new Set(operationIds).size).toBe(operationIds.length);
        expect(operationIds).toEqual(
            expect.arrayContaining([
                'register',
                'login',
                'bookAppointment',
                'listLedgerEntries',
                'createStreamTicket',
                'streamYard',
                'streamAvailability',
                'streamOrganization',
                'createPaymentCheckout',
                'createSubscriptionCheckout',
                'getSubscription',
                'getStatement',
                'receiveRazorpayWebhook',
                'openQueueSession',
            ]),
        );
        expect(operationIds).toHaveLength(55);
    });

    it('resolves every $ref and declares every path template parameter', async () => {
        const document: JsonObject = (await request(app).get('/api/openapi.json')).body;

        for (const ref of collectRefs(document, [])) {
            expect(resolvePointer(document, ref), ref).toBeDefined();
        }

        for (const { path, operation } of listOperations(document)) {
            const templateNames = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
            const parameters = (operation.parameters ?? []) as JsonObject[];
            const pathParams = parameters.filter((param) => param.in === 'path');

            expect(
                pathParams.map((param) => param.name),
                path,
            ).toEqual(templateNames);
        }
    });

    it('requires password confirmation and documents a wrong password for email verification', async () => {
        const { body } = await request(app).get('/api/openapi.json');
        const operation = findOperation(body, 'verifyEmail');

        expect(operation.requestBody).toMatchObject({
            required: true,
            content: {
                'application/json': { schema: { $ref: '#/components/schemas/VerifyEmailRequest' } },
            },
        });
        expect(body.components.schemas.VerifyEmailRequest.required.sort()).toEqual([
            'password',
            'token',
        ]);
        expect(Object.keys(readResponses(body, 'verifyEmail')).sort()).toEqual([
            '204',
            '400',
            '401',
            '429',
            '503',
        ]);
    });

    it('documents exactly the error codes the API can emit', async () => {
        const response = await request(app).get('/api/openapi.json');
        const errorSchema = response.body.components.schemas.ErrorEnvelope;

        expect(errorSchema.properties.error.properties.code.enum).toEqual([...ERROR_CODES]);
    });
});

describe('shared operations contract', () => {
    it('requires an Idempotency-Key header on exactly the five retry-safe writes', async () => {
        const document: JsonObject = (await request(app).get('/api/openapi.json')).body;
        const idempotentIds: unknown[] = [];

        for (const { operation } of listOperations(document)) {
            const parameters = (operation.parameters ?? []) as JsonObject[];
            const header = parameters.find((param) => param.name === 'Idempotency-Key');

            if (header !== undefined) {
                expect(header.in).toBe('header');
                expect(header.required).toBe(true);
                idempotentIds.push(operation.operationId);
            }
        }

        expect(idempotentIds.sort()).toEqual([
            'bookAppointment',
            'createPaymentCheckout',
            'createSubscriptionCheckout',
            'createWalkIn',
            'rescheduleAppointment',
        ]);
    });

    it('documents auth, rate-limit and 503 answers plus RateLimit-* success headers', async () => {
        const document: JsonObject = (await request(app).get('/api/openapi.json')).body;

        for (const { path, operation } of listOperations(document)) {
            const responses = operation.responses as JsonObject;
            const tags = operation.tags as string[];

            expect(Object.keys(responses), path).toContain('503');

            if (!OPERATIONS_TAGS.includes(tags[0] ?? '')) {
                continue;
            }

            expect(Object.keys(responses), path).toEqual(expect.arrayContaining(SIGNED_IN_ERRORS));

            for (const [status, response] of Object.entries(responses)) {
                if (status.startsWith('2')) {
                    const headers = (response as JsonObject).headers as JsonObject;

                    expect(Object.keys(headers), `${path} ${status}`).toEqual(
                        expect.arrayContaining(['RateLimit-Limit', 'RateLimit-Remaining']),
                    );
                }
            }
        }
    });

    it('publishes the shared 402, 429 and 503 responses as reusable components', async () => {
        const response = await request(app).get('/api/openapi.json');
        const components = response.body.components.responses;
        const rateLimitedHeaders = Object.keys(components.RateLimited.headers);

        expect(Object.keys(components)).toEqual(
            expect.arrayContaining(['PaymentRequired', 'RateLimited', 'DependencyUnavailable']),
        );
        expect(rateLimitedHeaders).toEqual(
            expect.arrayContaining(['Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining']),
        );
    });
});

describe('payments, billing and statements contract', () => {
    it('answers both checkouts with 201 for a new order and 200 for a reused one', async () => {
        const document: JsonObject = (await request(app).get('/api/openapi.json')).body;

        for (const operationId of ['createPaymentCheckout', 'createSubscriptionCheckout']) {
            const responses = readResponses(document, operationId);
            const created = readEnvelopeData(responses['201']);

            expect(created, operationId).toEqual({ $ref: '#/components/schemas/Checkout' });
            expect(readEnvelopeData(responses['200']), operationId).toEqual(created);
        }
    });

    it('documents a missing monthly statement as 404, never as a 202', async () => {
        const document: JsonObject = (await request(app).get('/api/openapi.json')).body;
        const responses = readResponses(document, 'getStatement');
        const notFound = responses['404'] as JsonObject;

        expect(Object.keys(responses)).not.toContain('202');
        expect(notFound.description).toContain('STATEMENT_NOT_FOUND');
    });

    it('gates both webhook endpoint routes behind the Pro plan', async () => {
        const document: JsonObject = (await request(app).get('/api/openapi.json')).body;

        for (const operationId of ['setWebhookEndpoint', 'deleteWebhookEndpoint']) {
            expect(Object.keys(readResponses(document, operationId)), operationId).toContain('402');
        }
    });

    it('shows the saved webhook URL on the subscription but never its secret', async () => {
        const response = await request(app).get('/api/openapi.json');
        const schemas = response.body.components.schemas;

        expect(Object.keys(schemas.Subscription.properties)).toContain('webhookEndpoint');
        expect(Object.keys(schemas.WebhookEndpoint.properties).sort()).toEqual([
            'hasSecret',
            'url',
        ]);
    });

    it('documents every paise amount as an integer, never a decimal or string', async () => {
        const document: JsonObject = (await request(app).get('/api/openapi.json')).body;
        const paiseFields = collectPaiseFields(document, []);

        expect(paiseFields.length).toBeGreaterThan(5);

        for (const schema of paiseFields) {
            expect(isIntegerSchema(document, schema), JSON.stringify(schema)).toBe(true);
        }
    });
});

describe('gateway webhook contract', () => {
    it('is public, unthrottled and signed with X-Razorpay-Signature', async () => {
        const document: JsonObject = (await request(app).get('/api/openapi.json')).body;
        const operation = findOperation(document, 'receiveRazorpayWebhook');
        const parameters = (operation.parameters ?? []) as JsonObject[];
        const signature = parameters.find((param) => param.name === 'X-Razorpay-Signature');

        expect(operation.tags).toEqual(['Webhooks']);
        expect(operation.security).toEqual([]);
        expect(signature?.in).toBe('header');
        expect(signature?.required).toBe(true);
        expect(Object.keys(operation.responses as JsonObject).sort()).toEqual([
            '200',
            '400',
            '503',
        ]);
    });

    it('keeps the Webhooks tag, which skips the signed-in error rule, to that one route', async () => {
        const document: JsonObject = (await request(app).get('/api/openapi.json')).body;
        const webhookIds = listOperations(document)
            .filter(({ operation }) => (operation.tags as string[]).includes('Webhooks'))
            .map(({ operation }) => operation.operationId);

        expect(webhookIds).toEqual(['receiveRazorpayWebhook']);
    });
});

describe('GET /api/docs', () => {
    it('allows only scripts carrying this response nonce', async () => {
        const response = await request(app).get('/api/docs');
        const scriptSrc = readScriptSrc(response.headers['content-security-policy']);
        const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(scriptSrc)?.[1];
        const scriptTags = response.text.match(/<script\b[^>]*>/g) ?? [];

        expect(response.status).toBe(200);
        expect(response.headers['content-type']).toMatch(/^text\/html/);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(scriptSrc).not.toContain('unsafe-inline');
        expect(nonce).toBeDefined();
        expect(scriptTags.length).toBeGreaterThan(0);

        for (const tag of scriptTags) {
            expect(tag).toContain(`nonce="${nonce}"`);
        }

        expect(response.text).toContain(`<script src="${SCALAR_BUNDLE_URL}"`);
    });

    it('issues a fresh nonce on every request', async () => {
        const first = await request(app).get('/api/docs');
        const second = await request(app).get('/api/docs');

        expect(first.headers['content-security-policy']).not.toBe(
            second.headers['content-security-policy'],
        );
    });

    it('leaves the strict global policy on every other route', async () => {
        const response = await request(app).get('/health');
        const scriptSrc = readScriptSrc(response.headers['content-security-policy']);

        expect(scriptSrc).toBe("script-src 'self'");
    });
});

describe('documented error envelope', () => {
    it('matches the body the error handler really sends', async () => {
        const response = await request(app).get('/api/v1/unknown');

        expect(response.status).toBe(404);
        expect(errorEnvelopeSchema.safeParse(response.body).success).toBe(true);
    });
});
