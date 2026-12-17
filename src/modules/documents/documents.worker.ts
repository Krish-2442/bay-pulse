import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { putPdf } from '../../infra/storage/s3-client.js';
import { gatePassFilename, gatePassObjectKey } from './document-keys.js';
import {
    buildGatePassInput,
    findLatestGatePassEventId,
    GATE_PASS_JOB,
    isGatePassStatus,
    loadGatePassSource,
    type GatePassJobData,
} from './documents.service.js';
import { renderGatePass } from './gate-pass.pdf.js';
import { DocumentInputError } from './pdf-text.js';

const DOCUMENT_CONCURRENCY = 2;

const gatePassDataSchema = z.object({ appointmentId: z.uuid(), eventId: z.uuid() });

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

export const processDocumentJob = async (job: Job): Promise<string> => {
    if (job.name !== GATE_PASS_JOB) {
        throw new UnrecoverableError(`Unknown document job "${job.name}"`);
    }

    // Job data is JSON from Redis (Bull Board can add jobs by hand); bad data never heals.
    const parsed = gatePassDataSchema.safeParse(job.data);

    if (!parsed.success) {
        throw new UnrecoverableError(`Job ${job.id} has invalid data: ${parsed.error.message}`);
    }

    return runGatePassJob(parsed.data);
};

// Rendering is CPU work on the event loop, so two at a time keeps a 1 GB host responsive.
export const createDocumentsWorker = (connection: Redis): Worker => {
    return new Worker('documents', processDocumentJob, {
        connection,
        concurrency: DOCUMENT_CONCURRENCY,
    });
};
