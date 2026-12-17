import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { env } from '../../config/env.js';
import {
    attachmentDisposition,
    buildS3ClientConfig,
    PDF_CONTENT_TYPE,
    s3SettingsFor,
} from './s3-client.js';

/** SigV4 refuses longer links: seven days. */
export const MAX_PRESIGN_SECONDS = 7 * 24 * 60 * 60;

export interface PresignedDownload {
    url: string;
    expiresAt: Date;
}

/**
 * Never sends a request: signing is local maths over method, host, path and query. Because the
 * Host is signed, this client uses the address the browser reaches (localhost:4566), not the
 * container-internal one (floci:4566) that uploads go to.
 */
const signingClient = new S3Client(
    buildS3ClientConfig(s3SettingsFor(env.S3_PUBLIC_ENDPOINT ?? env.AWS_ENDPOINT_URL)),
);

export const presignGetPdf = async (
    key: string,
    filename: string,
    ttlSeconds: number,
    client: S3Client = signingClient,
): Promise<PresignedDownload> => {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_PRESIGN_SECONDS) {
        throw new RangeError(`Presigned link lifetime must be 1..${MAX_PRESIGN_SECONDS} seconds`);
    }

    const command = new GetObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: key,
        ResponseContentType: PDF_CONTENT_TYPE,
        ResponseContentDisposition: attachmentDisposition(filename),
    });
    const url = await getSignedUrl(client, command, { expiresIn: ttlSeconds });

    return { url, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
};
