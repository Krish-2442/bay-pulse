import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

interface Argon2Settings {
    memory: number;
    passes: number;
    parallelism: number;
}

interface ParsedHash {
    settings: Argon2Settings;
    salt: Buffer;
    hash: Buffer;
}

// Runs on the libuv thread pool, so hashing never blocks the event loop.
const deriveKey = promisify(argon2);

// OWASP baseline for argon2id: 19 MiB of memory, 2 passes, 1 lane.
const CURRENT_SETTINGS: Argon2Settings = { memory: 19_456, passes: 2, parallelism: 1 };
const SALT_BYTES = 16;
const HASH_BYTES = 32;

// PHC string format: $argon2id$v=19$m=<KiB>,t=<passes>,p=<lanes>$<salt>$<hash> (base64, no padding).
const PHC_PATTERN =
    /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]{11,})\$([A-Za-z0-9+/]{22,})$/;

const encodeBase64 = (bytes: Buffer): string => bytes.toString('base64').replace(/=+$/, '');

const parsePhcHash = (phcHash: string): ParsedHash => {
    const match = PHC_PATTERN.exec(phcHash);

    if (match === null) {
        throw new Error('Unsupported password hash format');
    }

    const [, memory = '', passes = '', parallelism = '', salt = '', hash = ''] = match;

    return {
        settings: {
            memory: Number(memory),
            passes: Number(passes),
            parallelism: Number(parallelism),
        },
        salt: Buffer.from(salt, 'base64'),
        hash: Buffer.from(hash, 'base64'),
    };
};

export const hashPassword = async (password: string): Promise<string> => {
    const { memory, passes, parallelism } = CURRENT_SETTINGS;
    const salt = randomBytes(SALT_BYTES);

    const hash = await deriveKey('argon2id', {
        message: password,
        nonce: salt,
        memory,
        passes,
        parallelism,
        tagLength: HASH_BYTES,
    });

    const settings = `m=${memory},t=${passes},p=${parallelism}`;
    return `$argon2id$v=19$${settings}$${encodeBase64(salt)}$${encodeBase64(hash)}`;
};

/**
 * Re-derives the key with the salt and cost settings stored in the hash itself, so raising
 * CURRENT_SETTINGS later never breaks logins for accounts hashed with older settings.
 */
export const verifyPassword = async (password: string, phcHash: string): Promise<boolean> => {
    const { settings, salt, hash } = parsePhcHash(phcHash);

    const candidate = await deriveKey('argon2id', {
        message: password,
        nonce: salt,
        memory: settings.memory,
        passes: settings.passes,
        parallelism: settings.parallelism,
        tagLength: hash.length,
    });

    // Constant-time comparison: the time taken never depends on how many leading bytes match.
    return timingSafeEqual(candidate, hash);
};

// Hash of a random password that is thrown away, computed once at startup. Login verifies against
// it when an account has no password, so an unknown email costs the same argon2 work as a wrong
// password and response time cannot reveal which emails are registered.
export const dummyPasswordHash: Promise<string> = hashPassword(
    randomBytes(32).toString('base64url'),
);
