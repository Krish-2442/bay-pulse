import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true });

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const GUARDED_SECRETS = [
    'JWT_ACCESS_SECRET',
    'WEBHOOK_SECRET_ENC_KEY',
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'GITHUB_CLIENT_ID',
    'GITHUB_CLIENT_SECRET',
    'RAZORPAY_WEBHOOK_SECRET',
] as const;

// Matches the placeholders shipped in .env.example so production can never boot with them.
const TEMPLATE_VALUE = /replace|^local-|^0+$/i;

const emptyToUndefined = (value: unknown): unknown => (value === '' ? undefined : value);

const parseOrigins = (value: string): string[] => {
    const origins = value.split(',').map((origin) => origin.trim());
    return origins.filter((origin) => origin.length > 0);
};

const booleanFlag = (fallback: 'true' | 'false') => {
    return z
        .enum(['true', 'false'])
        .default(fallback)
        .transform((value) => value === 'true');
};

const envShape = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    // Exact number of proxies the host puts in front of the API. Too low and visitors share a
    // proxy's rate limit; too high and a client can spoof its address with X-Forwarded-For.
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
    APP_ORIGIN: z.url(),
    // OAuth callback base, registered character for character with each provider; never taken
    // from the Host header. Equals APP_ORIGIN in production, where one origin serves both.
    API_ORIGIN: z.url(),
    CORS_ORIGINS: z.string().transform(parseOrigins).pipe(z.array(z.url()).min(1)),

    // Least-privilege app role only; the owner (migration) credentials stay with the Prisma CLI.
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    // A serverless database needs longer than 2 s to accept its first connection after sleeping.
    DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(2_000),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),

    JWT_ACCESS_SECRET: z.string().min(32),
    WEBHOOK_SECRET_ENC_KEY: z.string().regex(/^[0-9a-f]{64}$/i, 'must be 64 hex characters'),

    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),
    GITHUB_CLIENT_ID: z.string().min(1),
    GITHUB_CLIENT_SECRET: z.string().min(1),

    PAYMENT_GATEWAY: z.enum(['stub', 'razorpay']).default('stub'),
    // The stub gateway needs no keys; the razorpay gateway refuses these placeholders below.
    RAZORPAY_KEY_ID: z.string().startsWith('rzp_').default('rzp_test_replace_me'),
    RAZORPAY_KEY_SECRET: z.string().min(1).default('replace-me'),
    RAZORPAY_WEBHOOK_SECRET: z.string().min(16),

    AWS_REGION: z.string().min(1),
    AWS_ENDPOINT_URL: z.preprocess(emptyToUndefined, z.url().optional()),
    AWS_ACCESS_KEY_ID: z.string().min(1),
    AWS_SECRET_ACCESS_KEY: z.string().min(1),
    S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
    // Presigned links are signed for this host (SigV4 covers Host); unset means AWS_ENDPOINT_URL.
    S3_PUBLIC_ENDPOINT: z.preprocess(emptyToUndefined, z.url().optional()),
    // Only matters with a custom endpoint: Floci needs path-style URLs, Tigris documents only
    // bucket subdomains for new buckets.
    S3_FORCE_PATH_STYLE: booleanFlag('true'),

    // brevo sends over HTTPS (port 443) for hosts that block outbound SMTP ports.
    MAIL_TRANSPORT: z.enum(['smtp', 'brevo']).default('smtp'),
    BREVO_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    SMTP_HOST: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    SMTP_PORT: z.preprocess(
        emptyToUndefined,
        z.coerce.number().int().min(1).max(65_535).optional(),
    ),
    SMTP_USER: z.preprocess(emptyToUndefined, z.string().optional()),
    SMTP_PASS: z.preprocess(emptyToUndefined, z.string().optional()),
    MAIL_FROM: z.string().min(3),
    // true skips .test/.example/.invalid/.localhost recipients (seed and demo accounts).
    MAIL_SUPPRESS_RESERVED_DOMAINS: z
        .enum(['true', 'false'])
        .default('false')
        .transform((value) => value === 'true'),
    // Optional free-tier caps per UTC day; unset means unlimited.
    MAIL_DAILY_LIMIT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(10).optional()),
    SIGNUP_DAILY_LIMIT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).optional()),

    // Every 5 minutes by default; production runs it far less often so a free database can sleep.
    NO_SHOW_SWEEP_INTERVAL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(300_000),

    // Runs the queue workers inside the API process, for hosts with no separate worker service.
    EMBEDDED_WORKERS: booleanFlag('false'),
    // Public demo: shared .test logins cannot change accounts, and the queue dashboard is read-only.
    DEMO_MODE: booleanFlag('false'),
    // Shared with the edge proxy; only requests carrying it may state the visitor's IP address.
    EDGE_PROXY_SECRET: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
});

const envSchema = envShape.superRefine((env, ctx) => {
    if (env.MAIL_TRANSPORT === 'smtp') {
        for (const key of ['SMTP_HOST', 'SMTP_PORT'] as const) {
            if (env[key] === undefined) {
                const message = 'required when MAIL_TRANSPORT is smtp';
                ctx.addIssue({ code: 'custom', path: [key], message });
            }
        }
    }

    if (env.MAIL_TRANSPORT === 'brevo' && env.BREVO_API_KEY === undefined) {
        const message = 'required when MAIL_TRANSPORT is brevo';
        ctx.addIssue({ code: 'custom', path: ['BREVO_API_KEY'], message });
    }

    // A real gateway with template keys would fail on the first checkout; refuse it at boot instead.
    if (env.PAYMENT_GATEWAY === 'razorpay') {
        for (const key of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET'] as const) {
            if (TEMPLATE_VALUE.test(env[key])) {
                const message = 'the razorpay gateway needs real Test Mode keys';
                ctx.addIssue({ code: 'custom', path: [key], message });
            }
        }
    }

    if (env.NODE_ENV !== 'production') {
        return;
    }

    // Fine for a public demo, where no money may move; captures still need a signed webhook.
    if (env.PAYMENT_GATEWAY === 'stub' && !env.DEMO_MODE) {
        const message = 'the stub gateway never takes real payments; only DEMO_MODE may use it';
        ctx.addIssue({ code: 'custom', path: ['PAYMENT_GATEWAY'], message });
    }

    for (const key of GUARDED_SECRETS) {
        if (TEMPLATE_VALUE.test(env[key])) {
            ctx.addIssue({ code: 'custom', path: [key], message: 'template value in production' });
        }
    }
});

export type Env = z.infer<typeof envSchema>;

export const loadEnv = (source: NodeJS.ProcessEnv): Env => {
    const result = envSchema.safeParse(source);

    if (!result.success) {
        throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
    }

    return result.data;
};

export const env = loadEnv(process.env);
