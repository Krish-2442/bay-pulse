import { argon2Sync, randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { dummyPasswordHash, hashPassword, verifyPassword } from '../../src/shared/password.js';

// The demo password and its precomputed hash, exactly as prisma/seed.ts stores them.
const SEED_PASSWORD = 'BayPulse#2026';
const SEED_HASH =
    '$argon2id$v=19$m=19456,t=2,p=1$nQ8MWTvXIIHr3Db5SSiMeQ$p7KlX8yZUIFN6n2eSRT28Pd2+34SaEEI/7kRpxMS7CQ';

const PHC_FORMAT = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/;

const PASSWORD = 'correct horse battery staple';

describe('password hashing', () => {
    it('produces salted argon2id PHC strings that verify only the original password', async () => {
        const first = await hashPassword(PASSWORD);
        const second = await hashPassword(PASSWORD);

        expect(first).toMatch(PHC_FORMAT);
        expect(second).not.toBe(first);
        await expect(verifyPassword(PASSWORD, first)).resolves.toBe(true);
        await expect(verifyPassword(`${PASSWORD}!`, first)).resolves.toBe(false);
    });

    it('verifies the hash shipped with the seed data', async () => {
        await expect(verifyPassword(SEED_PASSWORD, SEED_HASH)).resolves.toBe(true);
        await expect(verifyPassword('baypulse#2026', SEED_HASH)).resolves.toBe(false);
    });

    it('reads the cost settings from the stored hash, so older hashes keep working', async () => {
        const salt = randomBytes(16);
        const parameters = { message: PASSWORD, nonce: salt, parallelism: 1, tagLength: 32 };
        const key = argon2Sync('argon2id', { ...parameters, memory: 8_192, passes: 3 });

        const encode = (bytes: Buffer): string => bytes.toString('base64').replace(/=+$/, '');
        const olderHash = `$argon2id$v=19$m=8192,t=3,p=1$${encode(salt)}$${encode(key)}`;

        await expect(verifyPassword(PASSWORD, olderHash)).resolves.toBe(true);
    });

    it('keeps a startup dummy hash that matches no password', async () => {
        const dummy = await dummyPasswordHash;

        expect(dummy).toMatch(PHC_FORMAT);
        await expect(verifyPassword(SEED_PASSWORD, dummy)).resolves.toBe(false);
        await expect(verifyPassword('', dummy)).resolves.toBe(false);
    });

    it('refuses a hash it cannot parse instead of reporting a mismatch', async () => {
        const bcryptHash = '$2b$12$C6UzMDM.H6dfI/f/IKcEeO5Q6rIq8oB9aUQ0aYAJ7EtnE7G0d8T1e';

        await expect(verifyPassword(PASSWORD, bcryptHash)).rejects.toThrow(
            'Unsupported password hash format',
        );
    });
});
