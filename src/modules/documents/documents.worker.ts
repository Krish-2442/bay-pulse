import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { putPdf } from '../../infra/storage/s3-client.js';
import {
    gatePassFilename,
    gatePassObjectKey,
    receiptFilename,
    receiptObjectKey,
} from './document-keys.js';
import {
    buildGatePassInput,
    findLatestGatePassEventId,
    GATE_PASS_JOB,
    isGatePassStatus,
    loadGatePassSource,
    RECEIPT_JOB,
    type GatePassJobData,
    type ReceiptJobData,
} from './documents.service.js';
import { renderGatePass } from './gate-pass.pdf.js';
import { DocumentInputError } from './pdf-text.js';
import { buildReceiptInput, loadReceiptSource, loadReceivableLines } from './receipt-source.js';
import { renderReceipt } from './receipt.pdf.js';

const DOCUMENT_CONCURRENCY = 2;

const gatePassDataSchema = z.object({ appointmentId: z.uuid(), eventId: z.uuid() });
const receiptDataSchema = z.object({ paymentId: z.uuid() });

/**
 * Renders and stores one version of a gate pass. Re-reads the database first: a pass replaced
 * by a newer event, or a booking that ended, is skipped instead of uploading a stale PDF.
 */
export const runGatePassJob = async (data: GatePassJobData): Promise<string> => {
    const latestEventId = await findLatestGatePassEventId(data.appointmentId);

    if (latestEventId === null) {
        throw new UnrecoverableError(`Appointment ${data.appointmentId} has no gate pass event`);
    }

    if (latestEventId !== data.eventId) {
        return 'skipped: a newer gate pass replaced this one';
    }

    const source = await loadGatePassSource(data.appointmentId, data.eventId);

    if (source === null) {
        throw new UnrecoverableError(`Gate pass event ${data.eventId} not found`);
    }

    if (!isGatePassStatus(source.status)) {
        return `skipped: appointment is ${source.status}`;
    }

    const input = buildGatePassInput(env.APP_ORIGIN, data.appointmentId, data.eventId, source);
    let pdf: Buffer;

    try {
        pdf = await renderGatePass(input);
    } catch (error) {
        // Bad stored data renders the same way on every attempt, so retrying cannot help.
        if (error instanceof DocumentInputError) {
            throw new UnrecoverableError(`Gate pass input rejected: ${error.message}`);
        }

        throw error;
    }

    const key = gatePassObjectKey(data.appointmentId, data.eventId);
    await putPdf(key, pdf, gatePassFilename(data.appointmentId));

    return `uploaded ${key}`;
};

/** Renders and stores the receipt of one captured settlement payment. */
export const runReceiptJob = async (data: ReceiptJobData): Promise<string> => {
    const source = await loadReceiptSource(data.paymentId);

    if (source === null) {
        throw new UnrecoverableError(`Payment ${data.paymentId} is not a settlement payment`);
    }

    if (source.captureEventId === null || source.captureEventAt === null) {
        throw new UnrecoverableError(`Payment ${data.paymentId} is not captured`);
    }

    const lines = await loadReceivableLines(source, source.captureEventId, source.captureEventAt);
    let pdf: Buffer;

    try {
        pdf = await renderReceipt(buildReceiptInput(source, lines));
    } catch (error) {
        if (error instanceof DocumentInputError) {
            throw new UnrecoverableError(`Receipt input rejected: ${error.message}`);
        }

        throw error;
    }

    const key = receiptObjectKey(data.paymentId);
    await putPdf(key, pdf, receiptFilename(data.paymentId));

    return `uploaded ${key}`;
};

// Job data is JSON from Redis (Bull Board can add jobs by hand); bad data never heals.
const parseJobData = <T>(schema: z.ZodType<T>, job: Job): T => {
    const parsed = schema.safeParse(job.data);

    if (!parsed.success) {
        throw new UnrecoverableError(`Job ${job.id} has invalid data: ${parsed.error.message}`);
    }

    return parsed.data;
};

export const processDocumentJob = async (job: Job): Promise<string> => {
    switch (job.name) {
        case GATE_PASS_JOB:
            return runGatePassJob(parseJobData(gatePassDataSchema, job));
        case RECEIPT_JOB:
            return runReceiptJob(parseJobData(receiptDataSchema, job));
        default:
            throw new UnrecoverableError(`Unknown document job "${job.name}"`);
    }
};

// Rendering is CPU work on the event loop, so two at a time keeps a 1 GB host responsive.
export const createDocumentsWorker = (connection: Redis): Worker => {
    return new Worker('documents', processDocumentJob, {
        connection,
        concurrency: DOCUMENT_CONCURRENCY,
    });
};
