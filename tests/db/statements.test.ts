import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { carrierMoneyUrl, operatorLedgerUrl } from '../../src/infra/mail/email-links.js';
import { emailJobId, statementEmailSource, statementJobId } from '../../src/infra/queue/job-ids.js';
import { getQueue } from '../../src/infra/queue/queues.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { deleteObject, ensureBucket } from '../../src/infra/storage/s3-client.js';
import { statementObjectKey } from '../../src/modules/documents/document-keys.js';
import { queueMonthlyStatements } from '../../src/modules/documents/documents.service.js';
import { runStatementJob } from '../../src/modules/documents/documents.worker.js';
import { STATEMENT_TIME_ZONE } from '../../src/modules/documents/statement-source.js';
import { localDateOf } from '../../src/shared/facility-time.js';
import { createLogger } from '../../src/shared/logger.js';
import { createBookingYard, type BookingYard, type Member } from '../helpers/booking-fixtures.js';
import { seedCharge } from '../helpers/payment-fixtures.js';

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

// Every statement this file uploads, deleted from Floci at the end so reruns start clean.
const storedKeys: string[] = [];

beforeAll(async () => {
    await redis.connect();
    await ensureBucket();
});

afterAll(async () => {
    for (const key of storedKeys) {
        await deleteObject(key);
    }

    for (const name of ['documents', 'emails'] as const) {
        await getQueue(name).obliterate({ force: true });
    }

    await closeRedis();
});

// seedCharge posts its journal on the database clock, so its line lands in the current month.
const currentMonth = (): string => localDateOf(new Date(), STATEMENT_TIME_ZONE).slice(0, 7);

const getStatement = (member: Member, counterpartyOrgId: string, month: string) => {
    return request(app)
        .get(`/api/v1/statements?counterpartyOrgId=${counterpartyOrgId}&month=${month}`)
        .set('Authorization', member.bearer);
};

const downloadPdfHead = async (url: string): Promise<string> => {
    const download = await fetch(url);
    expect(download.status).toBe(200);

    const bytes = Buffer.from(await download.arrayBuffer());
    return bytes.subarray(0, 5).toString('latin1');
};

const generate = async (yard: BookingYard, month: string): Promise<string> => {
    for (const recipient of ['OPERATOR', 'CARRIER'] as const) {
        storedKeys.push(statementObjectKey(yard.operatorId, yard.carrierId, month, recipient));
    }

    return runStatementJob({ operatorOrgId: yard.operatorId, carrierOrgId: yard.carrierId, month });
};

describe('monthly statements', () => {
    it('queues statements for Pro operators only', async () => {
        const pro = await createBookingYard({ pro: true });
        const free = await createBookingYard();
        await seedCharge(pro, 72_500);
        await seedCharge(free, 10_000);
        const month = currentMonth();

        const queued = await queueMonthlyStatements(month);
        const documents = getQueue('documents');

        expect(queued).toBeGreaterThanOrEqual(1);
        expect(
            (await documents.getJob(statementJobId(pro.operatorId, pro.carrierId, month)))?.name,
        ).toBe('statement');
        expect(
            await documents.getJob(statementJobId(free.operatorId, free.carrierId, month)),
        ).toBeUndefined();
    });

    it('stores both copies and gives each side a working link to its own', async () => {
        const yard = await createBookingYard({ pro: true });
        await seedCharge(yard, 72_500);
        const month = currentMonth();

        await expect(generate(yard, month)).resolves.toBe(`uploaded 2 statements for ${month}`);

        const asOperator = await getStatement(yard.admin, yard.carrierId, month);
        const asCarrier = await getStatement(yard.dispatcher, yard.operatorId, month);

        expect(asOperator.status).toBe(200);
        expect(asOperator.body.data.expiresIn).toBe(900);
        expect(asOperator.body.data.url).toContain(`${month}-operator.pdf`);
        expect(asCarrier.status).toBe(200);
        expect(asCarrier.body.data.url).toContain(`${month}-carrier.pdf`);

        // A real HTTP download with no AWS credentials: the signature is the only permission.
        expect(await downloadPdfHead(asOperator.body.data.url)).toBe('%PDF-');
        expect(await downloadPdfHead(asCarrier.body.data.url)).toBe('%PDF-');

        const source = statementEmailSource(yard.operatorId, yard.carrierId, month);
        const emails = getQueue('emails');
        const operatorEmail = await emails.getJob(emailJobId(source, yard.admin.userId));
        const carrierEmail = await emails.getJob(emailJobId(source, yard.dispatcher.userId));

        expect(operatorEmail?.data).toMatchObject({
            template: 'monthly-statement',
            data: { recipient: 'OPERATOR', month, closingBalancePaise: 72_500 },
        });
        expect(operatorEmail?.data.data.statementsUrl).toBe(operatorLedgerUrl(yard.carrierId));
        expect(carrierEmail?.data.data.recipient).toBe('CARRIER');
        expect(carrierEmail?.data.data.statementsUrl).toBe(carrierMoneyUrl());
    });

    it('answers STATEMENT_NOT_FOUND for a month never generated and hides other tenants', async () => {
        const yard = await createBookingYard({ pro: true });
        await seedCharge(yard, 15_000);
        const otherYard = await createBookingYard({ pro: true });

        const neverGenerated = await getStatement(yard.admin, yard.carrierId, '2020-01');
        const stranger = await getStatement(otherYard.admin, yard.carrierId, currentMonth());
        const clerk = await getStatement(yard.clerk, yard.carrierId, currentMonth());
        const badMonth = await getStatement(yard.admin, yard.carrierId, '2026-13');

        expect(neverGenerated.status).toBe(404);
        expect(neverGenerated.body.error.code).toBe('STATEMENT_NOT_FOUND');
        // A carrier the operator never worked with looks exactly like an unknown id.
        expect(stranger.status).toBe(404);
        expect(stranger.body.error.code).toBe('NOT_FOUND');
        expect(clerk.status).toBe(403);
        expect(badMonth.status).toBe(400);
    });
});
