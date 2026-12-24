import {
    CreateBucketCommand,
    DeleteObjectCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    PutObjectCommand,
    S3Client,
    S3ServiceException,
    type BucketLocationConstraint,
    type CreateBucketCommandInput,
    type S3ClientConfig,
} from '@aws-sdk/client-s3';

import { env } from '../../config/env.js';

/** Everything an S3 client needs; the endpoint is undefined for real AWS S3. */
export interface S3Settings {
    region: string;
    endpoint: string | undefined;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle?: boolean;
}

export const PDF_CONTENT_TYPE = 'application/pdf';

// Only characters that can never break out of the Content-Disposition header value.
const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.pdf$/;

export const buildS3ClientConfig = (settings: S3Settings): S3ClientConfig => {
    const config: S3ClientConfig = {
        region: settings.region,
        credentials: {
            accessKeyId: settings.accessKeyId,
            secretAccessKey: settings.secretAccessKey,
        },
        // SDK 3.729+ checksums every request by default; S3-compatible stores often reject that,
        // and it would sign x-amz-checksum-mode into download links. Send one only when required.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
    };

    // Floci needs the bucket in the path, since "baypulse-documents.localhost" does not resolve.
    // Tigris documents the opposite for newer buckets: each one on its own subdomain.
    if (settings.endpoint !== undefined) {
        config.endpoint = settings.endpoint;
        config.forcePathStyle = settings.forcePathStyle ?? true;
    }

    return config;
};

export const s3SettingsFor = (endpoint: string | undefined): S3Settings => {
    return {
        region: env.AWS_REGION,
        endpoint,
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
    };
};

// Server-side calls only. The constructor opens no socket, so importing this file is free.
export const s3Client = new S3Client(buildS3ClientConfig(s3SettingsFor(env.AWS_ENDPOINT_URL)));

/**
 * HEAD responses have no body, so S3 cannot send an XML error code: a missing key arrives as
 * "NotFound". GetObject says "NoSuchKey". Everything else (403, NoSuchBucket, network) is a fault.
 */
export const isNotFoundError = (error: unknown): boolean => {
    if (!(error instanceof S3ServiceException)) {
        return false;
    }

    return error.name === 'NotFound' || error.name === 'NoSuchKey';
};

export const attachmentDisposition = (filename: string): string => {
    if (!SAFE_FILENAME.test(filename)) {
        throw new Error(`Unsafe download filename "${filename}"`);
    }

    return `attachment; filename="${filename}"`;
};

/** Real S3 rejects a region body in us-east-1 and requires one everywhere else. */
export const createBucketInput = (bucket: string, region: string): CreateBucketCommandInput => {
    if (region === 'us-east-1') {
        return { Bucket: bucket };
    }

    return {
        Bucket: bucket,
        CreateBucketConfiguration: { LocationConstraint: region as BucketLocationConstraint },
    };
};

/**
 * Creates the bucket on a local or CI store; production buckets are provisioned by hand.
 * Safe when two processes boot together: the slower CreateBucket finds it already owned.
 */
export const ensureBucket = async (): Promise<'exists' | 'created'> => {
    try {
        await s3Client.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
        return 'exists';
    } catch (error) {
        if (!isNotFoundError(error)) {
            throw error;
        }
    }

    try {
        await s3Client.send(
            new CreateBucketCommand(createBucketInput(env.S3_BUCKET, env.AWS_REGION)),
        );
        return 'created';
    } catch (error) {
        if (error instanceof S3ServiceException && error.name === 'BucketAlreadyOwnedByYou') {
            return 'exists';
        }

        throw error;
    }
};

/** True when the object is stored; a network, permission or bucket error propagates. */
export const objectExists = async (key: string): Promise<boolean> => {
    try {
        await s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
        return true;
    } catch (error) {
        if (isNotFoundError(error)) {
            return false;
        }

        throw error;
    }
};

/**
 * Same key, same bytes: a retried job simply overwrites. The headers are stored on the object
 * too, so a store that ignores signed response overrides still serves a named PDF.
 */
export const putPdf = async (key: string, body: Buffer, filename: string): Promise<void> => {
    await s3Client.send(
        new PutObjectCommand({
            Bucket: env.S3_BUCKET,
            Key: key,
            Body: body,
            ContentType: PDF_CONTENT_TYPE,
            ContentDisposition: attachmentDisposition(filename),
        }),
    );
};

export const deleteObject = async (key: string): Promise<void> => {
    await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
};
