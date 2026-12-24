import { describe, expect, it } from 'vitest';

import {
    buildSeedPlan,
    DEMO_PASSWORD,
    resolveAdminPassword,
    type SeedTarget,
} from '../../prisma/seed.js';

const STRONG_PASSWORD = 'a-long-private-passphrase';

const LOCAL: SeedTarget = {
    databaseUrl: 'postgresql://app:secret@localhost:5432/baypulse',
    nodeEnv: 'development',
    demoMode: false,
    adminPassword: undefined,
};

const HOSTED: SeedTarget = {
    databaseUrl: 'postgresql://app:secret@db.example:5432/baypulse?sslmode=require',
    nodeEnv: 'development',
    demoMode: true,
    adminPassword: STRONG_PASSWORD,
};

describe('seed target guard', () => {
    it('keeps the published password for a local database', () => {
        expect(resolveAdminPassword(LOCAL)).toBeNull();
        expect(resolveAdminPassword({ ...LOCAL, adminPassword: '' })).toBeNull();
    });

    it('refuses a hosted database without demo mode, whatever NODE_ENV says', () => {
        expect(() => resolveAdminPassword({ ...HOSTED, demoMode: false })).toThrow(/DEMO_MODE/);
    });

    it('treats NODE_ENV=production as hosted even on localhost', () => {
        expect(() => resolveAdminPassword({ ...LOCAL, nodeEnv: 'production' })).toThrow(
            /DEMO_MODE/,
        );
    });

    it('refuses a missing, short or published admin password', () => {
        const withPassword = (adminPassword: string | undefined) => {
            return () => resolveAdminPassword({ ...HOSTED, adminPassword });
        };

        expect(withPassword(undefined)).toThrow(/is required/);
        expect(withPassword('elevenchars')).toThrow(/12 to 128/);
        expect(withPassword(DEMO_PASSWORD)).toThrow(/must differ/);
    });

    it('returns a strong password for a hosted demo database', () => {
        expect(resolveAdminPassword(HOSTED)).toBe(STRONG_PASSWORD);
    });
});

describe('seeded platform admin', () => {
    it('is the only account that gets the private password', () => {
        const plan = buildSeedPlan('2026-12-23', 'private-hash');
        const changed = plan.users.filter((user) => user.passwordHash === 'private-hash');

        expect(changed.map((user) => user.role)).toEqual(['PLATFORM_ADMIN']);
    });
});
