import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const FORMAT_VERSION = 'v1';

const keyFrom = (keyHex: string): Buffer => {
    const key = Buffer.from(keyHex, 'hex');

    if (key.length !== 32) {
        throw new Error('Encryption key must be 32 bytes (64 hex characters)');
    }

    return key;
};

/**
 * AES-256-GCM with a fresh random IV per call, stored as "v1.iv.tag.ciphertext" (base64url).
 * The version prefix leaves room for a future key rotation.
 */
export const encryptSecret = (plaintext: string, keyHex: string): string => {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, keyFrom(keyHex), iv, {
        authTagLength: AUTH_TAG_BYTES,
    });
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    return [
        FORMAT_VERSION,
        iv.toString('base64url'),
        tag.toString('base64url'),
        body.toString('base64url'),
    ].join('.');
};

/** Throws when the stored value was changed in any way: GCM checks the tag before returning. */
export const decryptSecret = (stored: string, keyHex: string): string => {
    const [version, iv, tag, body] = stored.split('.');

    if (version !== FORMAT_VERSION || iv === undefined || tag === undefined || body === undefined) {
        throw new Error('Unrecognised encrypted secret format');
    }

    // Pinning the tag length stops a truncated tag from weakening the integrity check.
    const decipher = createDecipheriv(ALGORITHM, keyFrom(keyHex), Buffer.from(iv, 'base64url'), {
        authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));

    const plaintext = Buffer.concat([
        decipher.update(Buffer.from(body, 'base64url')),
        decipher.final(),
    ]);

    return plaintext.toString('utf8');
};
