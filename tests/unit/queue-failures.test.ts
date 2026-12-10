import { UnrecoverableError } from 'bullmq';
import { describe, expect, it } from 'vitest';

import { toJobFailure } from '../../src/infra/mail/email.worker.js';
import { isFinalFailure } from '../../src/infra/queue/dead-letter.js';

/** An SMTP error shaped like the ones Nodemailer rejects with. */
const smtpError = (fields: { code?: string; responseCode?: number }): Error => {
    return Object.assign(new Error('SMTP failure'), fields);
};

describe('email job failures', () => {
    it('retries transient failures with the original error', () => {
        const timeout = smtpError({ code: 'ETIMEDOUT' });
        const busy = smtpError({ responseCode: 421 });
        const badSequence = smtpError({ responseCode: 503 });

        expect(toJobFailure(timeout)).toBe(timeout);
        expect(toJobFailure(busy)).toBe(busy);
        expect(toJobFailure(badSequence)).toBe(badSequence);
    });

    it('stops at once on a permanent refusal or a configuration error', () => {
        const rejected = toJobFailure(smtpError({ responseCode: 550 }));
        const badLogin = toJobFailure(smtpError({ code: 'EAUTH', responseCode: 535 }));

        expect(rejected).toBeInstanceOf(UnrecoverableError);
        expect(rejected.message).toMatch(/^permanent mail failure/);
        expect(badLogin).toBeInstanceOf(UnrecoverableError);
        expect(badLogin.message).toMatch(/^config mail failure/);
    });
});

describe('final failure detection', () => {
    const retryable = new Error('Mailpit is down');

    it('waits for the last attempt before calling a failure final', () => {
        expect(isFinalFailure({ attemptsMade: 1, opts: { attempts: 5 } }, retryable)).toBe(false);
        expect(isFinalFailure({ attemptsMade: 4, opts: { attempts: 5 } }, retryable)).toBe(false);
        expect(isFinalFailure({ attemptsMade: 5, opts: { attempts: 5 } }, retryable)).toBe(true);
    });

    it('treats a job without an attempts option as a single attempt', () => {
        expect(isFinalFailure({ attemptsMade: 1, opts: {} }, retryable)).toBe(true);
    });

    it('treats UnrecoverableError as final on the first attempt', () => {
        const unrecoverable = new UnrecoverableError('permanent mail failure');
        const firstOfFive = { attemptsMade: 1, opts: { attempts: 5 } };

        expect(isFinalFailure(firstOfFive, unrecoverable)).toBe(true);
    });
});
