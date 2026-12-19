import { describe, expect, it } from 'vitest';

import { loadEnv } from '../../src/config/env.js';

describe('loadEnv', () => {
    it('parses the committed template into typed values', () => {
        const env = loadEnv(process.env);

        expect(env.PORT).toBe(4000);
        expect(env.API_ORIGIN).toBe('http://localhost:4000');
        expect(env.CORS_ORIGINS).toEqual(['http://localhost:5173']);
        expect(env.SMTP_USER).toBeUndefined();
    });

    it('fails fast when a required variable is missing', () => {
        const { DATABASE_URL: _omitted, ...withoutDatabase } = process.env;

        expect(() => loadEnv(withoutDatabase)).toThrow(/DATABASE_URL/);
    });

    it('rejects template secrets in production', () => {
        const production = { ...process.env, NODE_ENV: 'production' };

        expect(() => loadEnv(production)).toThrow(/JWT_ACCESS_SECRET/);
    });

    it('uses the stub gateway by default and refuses it in production', () => {
        const { PAYMENT_GATEWAY: _omitted, ...withoutGateway } = process.env;

        expect(loadEnv(withoutGateway).PAYMENT_GATEWAY).toBe('stub');
        expect(() => loadEnv({ ...process.env, NODE_ENV: 'production' })).toThrow(
            /PAYMENT_GATEWAY/,
        );
    });

    it('refuses the razorpay gateway with template keys', () => {
        const razorpay = { ...process.env, PAYMENT_GATEWAY: 'razorpay' };

        expect(() => loadEnv(razorpay)).toThrow(/RAZORPAY_KEY_SECRET/);
    });
});
