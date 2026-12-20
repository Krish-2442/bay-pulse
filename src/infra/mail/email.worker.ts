import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';

import { env } from '../../config/env.js';
import { DailyMailLimitError } from './mail-quota.js';
import {
    classifyMailError,
    composeEmail,
    deliverEmail,
    type MailMessage,
    type OutgoingEmail,
} from './mailer.js';

export const EMAIL_JOB_NAME = 'send';

const EMAIL_CONCURRENCY = 5;

const messageOf = (error: unknown): string => {
    return error instanceof Error ? error.message : String(error);
};

/**
 * Only a transient failure (timeout, dropped socket, 4xx, 503) is worth another attempt. A 5xx
 * refusal or bad credentials give the same answer every time, so the job fails at once instead
 * of spending its remaining attempts.
 */
export const toJobFailure = (error: unknown): Error => {
    const kind = classifyMailError(error);

    if (kind === 'transient') {
        return error instanceof Error ? error : new Error(messageOf(error));
    }

    return new UnrecoverableError(`${kind} mail failure: ${messageOf(error)}`);
};

export const processEmailJob = async (job: Job<MailMessage>): Promise<string> => {
    let email: OutgoingEmail;

    // A message that cannot be rendered never will be: retrying would only delay the alarm.
    try {
        email = composeEmail(job.data, env.MAIL_FROM);
    } catch (error) {
        throw new UnrecoverableError(`Email cannot be rendered: ${messageOf(error)}`);
    }

    try {
        return await deliverEmail(email, job.data.template);
    } catch (error) {
        // Over today's budget: a retry within the backoff window would hit the same cap.
        if (error instanceof DailyMailLimitError) {
            return 'skipped: daily mail limit reached';
        }

        throw toJobFailure(error);
    }
};

export const createEmailWorker = (connection: Redis): Worker<MailMessage> => {
    return new Worker<MailMessage>('emails', processEmailJob, {
        connection,
        concurrency: EMAIL_CONCURRENCY,
    });
};
