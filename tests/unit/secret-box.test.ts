import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { decryptSecret, encryptSecret } from '../../src/shared/secret-box.js';

const KEY = randomBytes(32).toString('hex');
const SECRET = 'whsec_demo-secret-for-tests-only';

/** Swaps one character of a base64url part for a different valid one. */
const flipFirstChar = (part: string): string => {
    const replacement = part.startsWith('A') ? 'B' : 'A';
    return `${replacement}${part.slice(1)}`;
};

const replacePart = (stored: string, index: number, value: string): string => {
    const parts = stored.split('.');
    parts[index] = value;
    return parts.join('.');
};

describe('webhook secret encryption (AES-256-GCM)', () => {
    it('round-trips and never repeats a ciphertext for the same secret', () => {
        const first = encryptSecret(SECRET, KEY);
        const second = encryptSecret(SECRET, KEY);

        expect(first.split('.')).toHaveLength(4);
        expect(first.startsWith('v1.')).toBe(true);
        expect(first).not.toContain(SECRET);
        expect(second).not.toBe(first);
        expect(decryptSecret(first, KEY)).toBe(SECRET);
        expect(decryptSecret(second, KEY)).toBe(SECRET);
    });

    it('refuses a changed ciphertext, IV or tag instead of returning a wrong secret', () => {
        const stored = encryptSecret(SECRET, KEY);
        const [, iv = '', tag = '', body = ''] = stored.split('.');

        for (const tampered of [
            replacePart(stored, 3, flipFirstChar(body)),
            replacePart(stored, 1, flipFirstChar(iv)),
            replacePart(stored, 2, flipFirstChar(tag)),
        ]) {
            expect(() => decryptSecret(tampered, KEY)).toThrow();
        }
    });

    it('refuses a truncated tag, another key and an unknown format', () => {
        const stored = encryptSecret(SECRET, KEY);
        const [, , tag = ''] = stored.split('.');
        const shortTag = Buffer.from(tag, 'base64url').subarray(0, 4).toString('base64url');

        expect(() => decryptSecret(replacePart(stored, 2, shortTag), KEY)).toThrow();
        expect(() => decryptSecret(stored, randomBytes(32).toString('hex'))).toThrow();
        expect(() => decryptSecret(`v2.${stored.slice(3)}`, KEY)).toThrow('format');
        expect(() => encryptSecret(SECRET, 'abcd')).toThrow('32 bytes');
    });
});
