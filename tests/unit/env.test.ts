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

    describe('stub gateway in production', () => {
        // Every guarded secret is real-looking and the Razorpay API keys are absent.
        const {
            RAZORPAY_KEY_ID: _keyId,
            RAZORPAY_KEY_SECRET: _keySecret,
            ...withoutRazorpayKeys
        } = process.env;
        const publicDemo = {
            ...withoutRazorpayKeys,
            NODE_ENV: 'production',
            DEMO_MODE: 'true',
            PAYMENT_GATEWAY: 'stub',
            JWT_ACCESS_SECRET: 'a1'.repeat(32),
            WEBHOOK_SECRET_ENC_KEY: 'b2'.repeat(32),
            GOOGLE_CLIENT_ID: 'demo.apps.googleusercontent.com',
            GOOGLE_CLIENT_SECRET: 'google-secret',
            GITHUB_CLIENT_ID: 'github-id',
            GITHUB_CLIENT_SECRET: 'github-secret',
            RAZORPAY_WEBHOOK_SECRET: 'c3'.repeat(32),
        };

        it('is allowed for a public demo, without any Razorpay API keys', () => {
            expect(loadEnv(publicDemo).PAYMENT_GATEWAY).toBe('stub');
        });

        it('is refused as soon as demo mode is off', () => {
            expect(() => loadEnv({ ...publicDemo, DEMO_MODE: 'false' })).toThrow(/PAYMENT_GATEWAY/);
        });

        it('still needs a real webhook secret', () => {
            const { RAZORPAY_WEBHOOK_SECRET: _secret, ...withoutSecret } = publicDemo;
            const template = 'local-webhook-simulator-secret';

            expect(() => loadEnv(withoutSecret)).toThrow(/RAZORPAY_WEBHOOK_SECRET/);
            expect(() => loadEnv({ ...publicDemo, RAZORPAY_WEBHOOK_SECRET: template })).toThrow(
                /RAZORPAY_WEBHOOK_SECRET/,
            );
        });

        it('does not let the razorpay gateway start without keys', () => {
            expect(() => loadEnv({ ...publicDemo, PAYMENT_GATEWAY: 'razorpay' })).toThrow(
                /RAZORPAY_KEY_ID/,
            );
        });
    });

    it('refuses the razorpay gateway with template keys', () => {
        const razorpay = { ...process.env, PAYMENT_GATEWAY: 'razorpay' };

        expect(() => loadEnv(razorpay)).toThrow(/RAZORPAY_KEY_SECRET/);
    });

    it('keeps every hosting switch at its local default', () => {
        expect(loadEnv(process.env)).toMatchObject({
            EMBEDDED_WORKERS: false,
            DEMO_MODE: false,
            S3_FORCE_PATH_STYLE: true,
            DATABASE_CONNECT_TIMEOUT_MS: 2_000,
        });
        expect(loadEnv(process.env).EDGE_PROXY_SECRET).toBeUndefined();
    });

    it('parses the hosted values and refuses unusable ones', () => {
        const hosted = loadEnv({
            ...process.env,
            EMBEDDED_WORKERS: 'true',
            S3_FORCE_PATH_STYLE: 'false',
            DATABASE_CONNECT_TIMEOUT_MS: '10000',
        });

        expect(hosted.EMBEDDED_WORKERS).toBe(true);
        expect(hosted.S3_FORCE_PATH_STYLE).toBe(false);
        expect(hosted.DATABASE_CONNECT_TIMEOUT_MS).toBe(10_000);

        // A typo must stop the boot, not silently switch the demo protection off.
        expect(() => loadEnv({ ...process.env, DEMO_MODE: 'yes' })).toThrow(/DEMO_MODE/);
        expect(() => loadEnv({ ...process.env, EDGE_PROXY_SECRET: 'short' })).toThrow(
            /EDGE_PROXY_SECRET/,
        );
    });
});
