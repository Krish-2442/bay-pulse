import { S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import type { Job } from 'bullmq';
import { describe, expect, it } from 'vitest';

import { env } from '../../src/config/env.js';
import { gatePassJobId } from '../../src/infra/queue/job-ids.js';
import { MAX_PRESIGN_SECONDS, presignGetPdf } from '../../src/infra/storage/presign.js';
import {
    attachmentDisposition,
    buildS3ClientConfig,
    createBucketInput,
    isNotFoundError,
} from '../../src/infra/storage/s3-client.js';
import { gatePassFilename, gatePassObjectKey } from '../../src/modules/documents/document-keys.js';
import { isGatePassStatus } from '../../src/modules/documents/documents.service.js';
import { processDocumentJob } from '../../src/modules/documents/documents.worker.js';

const APPOINTMENT_ID = '01933b8e-7c4a-7d10-8a2b-3c4d5e6f7a8b';
const EVENT_ID = '01933b8e-9f00-7e21-9b3c-4d5e6f7a8b9c';

const s3Error = (name: string, httpStatusCode: number): S3ServiceException => {
    return new S3ServiceException({ name, $fault: 'client', $metadata: { httpStatusCode } });
};

const clientFor = (endpoint: string): S3Client => {
    return new S3Client(
        buildS3ClientConfig({
            region: 'ap-south-1',
            endpoint,
            accessKeyId: 'test',
            secretAccessKey: 'test',
        }),
    );
};

describe('object keys and job ids', () => {
    it('derives one deterministic key per issued pass', () => {
        expect(gatePassObjectKey(APPOINTMENT_ID, EVENT_ID)).toBe(
            `gate-passes/${APPOINTMENT_ID}/${EVENT_ID}.pdf`,
        );
        expect(gatePassFilename(APPOINTMENT_ID)).toBe(`gate-pass-${APPOINTMENT_ID}.pdf`);
        expect(gatePassJobId(EVENT_ID)).toBe(`gatepass-${EVENT_ID}`);
    });

    it('refuses ids that could change the key path', () => {
        expect(() => gatePassObjectKey('../../etc', EVENT_ID)).toThrow(/must be a UUID/);
        expect(() => gatePassObjectKey(APPOINTMENT_ID, 'x/../y')).toThrow(/must be a UUID/);
    });
});

describe('S3 error classification', () => {
    it('treats only a missing key as "not stored"', () => {
        expect(isNotFoundError(s3Error('NotFound', 404))).toBe(true);
        expect(isNotFoundError(s3Error('NoSuchKey', 404))).toBe(true);

        // A missing bucket, a permission problem or a dead socket must surface, not become 202.
        expect(isNotFoundError(s3Error('NoSuchBucket', 404))).toBe(false);
        expect(isNotFoundError(s3Error('AccessDenied', 403))).toBe(false);
        expect(isNotFoundError(new Error('connect ECONNREFUSED 127.0.0.1:4566'))).toBe(false);
    });
});

describe('S3 client settings', () => {
    it('uses path-style URLs and checksums only when required on a custom endpoint', () => {
        const local = buildS3ClientConfig({
            region: 'ap-south-1',
            endpoint: 'http://localhost:4566',
            accessKeyId: 'test',
            secretAccessKey: 'test',
        });
        const aws = buildS3ClientConfig({
            region: 'ap-south-1',
            endpoint: undefined,
            accessKeyId: 'test',
            secretAccessKey: 'test',
        });

        expect(local).toMatchObject({
            endpoint: 'http://localhost:4566',
            forcePathStyle: true,
            requestChecksumCalculation: 'WHEN_REQUIRED',
            responseChecksumValidation: 'WHEN_REQUIRED',
        });
        expect(aws.endpoint).toBeUndefined();
        expect(aws.forcePathStyle).toBeUndefined();
    });

    it('puts the bucket in the host name when path-style is off', async () => {
        const client = new S3Client(
            buildS3ClientConfig({
                region: 'auto',
                endpoint: 'https://storage.example',
                accessKeyId: 'test',
                secretAccessKey: 'test',
                forcePathStyle: false,
            }),
        );
        const { url } = await presignGetPdf('receipts/a.pdf', 'a.pdf', 60, client);

        expect(new URL(url).host).toBe(`${env.S3_BUCKET}.storage.example`);
        expect(new URL(url).pathname).toBe('/receipts/a.pdf');
    });

    it('sends a region body on CreateBucket everywhere except us-east-1', () => {
        expect(createBucketInput('docs', 'us-east-1')).toEqual({ Bucket: 'docs' });
        expect(createBucketInput('docs', 'ap-south-1')).toEqual({
            Bucket: 'docs',
            CreateBucketConfiguration: { LocationConstraint: 'ap-south-1' },
        });
    });

    it('rejects download filenames that could inject header text', () => {
        expect(attachmentDisposition('gate-pass-1.pdf')).toBe(
            'attachment; filename="gate-pass-1.pdf"',
        );
        expect(() => attachmentDisposition('a"; x=y.pdf')).toThrow(/Unsafe/);
        expect(() => attachmentDisposition('report\r\nSet-Cookie: a.pdf')).toThrow(/Unsafe/);
    });
});

describe('presigned download links', () => {
    const key = gatePassObjectKey(APPOINTMENT_ID, EVENT_ID);
    const filename = gatePassFilename(APPOINTMENT_ID);

    it('signs for the browser-facing host with no checksum mode', async () => {
        const { url, expiresAt } = await presignGetPdf(
            key,
            filename,
            900,
            clientFor('http://localhost:4566'),
        );
        const link = new URL(url);

        expect(link.host).toBe('localhost:4566');
        expect(link.pathname).toBe(`/${env.S3_BUCKET}/${key}`);
        expect(link.searchParams.get('X-Amz-Expires')).toBe('900');
        expect(link.searchParams.get('response-content-type')).toBe('application/pdf');
        expect(link.searchParams.get('response-content-disposition')).toBe(
            `attachment; filename="${filename}"`,
        );
        expect(link.searchParams.has('X-Amz-Signature')).toBe(true);
        expect(link.searchParams.has('x-amz-checksum-mode')).toBe(false);
        expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 890_000);
    });

    it('signs the host it was built for, which is why links use a separate client', async () => {
        const internal = await presignGetPdf(key, filename, 60, clientFor('http://floci:4566'));
        expect(new URL(internal.url).host).toBe('floci:4566');

        const publicEndpoint = env.S3_PUBLIC_ENDPOINT ?? env.AWS_ENDPOINT_URL;
        const fallback = await presignGetPdf(key, filename, 60);
        expect(new URL(fallback.url).host).toBe(new URL(String(publicEndpoint)).host);
    });

    it('refuses lifetimes SigV4 would reject', async () => {
        await expect(presignGetPdf(key, filename, 0)).rejects.toThrow(RangeError);
        await expect(presignGetPdf(key, filename, MAX_PRESIGN_SECONDS + 1)).rejects.toThrow(
            RangeError,
        );
    });
});

describe('gate pass rules', () => {
    it('issues passes only until the truck has left', () => {
        expect(isGatePassStatus('CONFIRMED')).toBe(true);
        expect(isGatePassStatus('CHECKED_IN')).toBe(true);
        expect(isGatePassStatus('AT_DOOR')).toBe(true);
        expect(isGatePassStatus('COMPLETED')).toBe(false);
        expect(isGatePassStatus('CANCELLED')).toBe(false);
        expect(isGatePassStatus('NO_SHOW')).toBe(false);
    });

    it('fails a malformed or unknown job for good, before touching the database', async () => {
        const badData = { id: 'job-1', name: 'gate-pass', data: { appointmentId: 'nope' } };
        const unknownName = { id: 'job-2', name: 'invoice', data: {} };

        await expect(processDocumentJob(badData as unknown as Job)).rejects.toMatchObject({
            name: 'UnrecoverableError',
        });
        await expect(processDocumentJob(unknownName as unknown as Job)).rejects.toMatchObject({
            name: 'UnrecoverableError',
        });
    });
});
