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

const readScriptSrc = (header: string | undefined): string => {
    const directive = (header ?? '').split(';').find((part) => part.startsWith('script-src '));
    return directive ?? '';
};

describe('GET /api/openapi.json', () => {
    it('serves an OpenAPI 3.1 document with one unique id per identity operation', async () => {
        const response = await request(app).get('/api/openapi.json');
        const operations = listOperations(response.body);
        const operationIds = operations.map(({ operation }) => operation.operationId);

        expect(response.status).toBe(200);
        expect(response.headers['cache-control']).toBe('no-cache');
        expect(response.body.openapi).toBe('3.1.0');
        expect(response.body.servers).toEqual([{ url: '/', description: 'This server' }]);
        expect(new Set(operationIds).size).toBe(operationIds.length);
        expect(operationIds).toEqual(
            expect.arrayContaining(['register', 'login', 'refreshSession', 'createOrganization']),
        );
        expect(operationIds).toHaveLength(15);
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

    it('documents exactly the error codes the API can emit', async () => {
        const response = await request(app).get('/api/openapi.json');
        const errorSchema = response.body.components.schemas.ErrorEnvelope;

        expect(errorSchema.properties.error.properties.code.enum).toEqual([...ERROR_CODES]);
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
