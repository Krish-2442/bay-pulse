import { env } from '../../config/env.js';
import { createLogger } from '../../shared/logger.js';
import { redis } from '../redis/redis-client.js';
import type { MailTemplate } from './templates/index.js';

// Without this headroom a busy day of reminders could block every new sign-up's link.
const PRIORITY_TEMPLATES: MailTemplate[] = ['verify-email'];
const NORMAL_SHARE = 0.8;
const COUNTER_TTL_SECONDS = 48 * 60 * 60;

// Reads and increments in one step, and never counts a refused send.
const CLAIM_SLOT_LUA = `#!lua
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if used >= tonumber(ARGV[1]) then
    return 0
end
redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], ARGV[2])
return 1`;

const logger = createLogger('mail-quota');

export class DailyMailLimitError extends Error {
    constructor(template: MailTemplate, cap: number) {
        super(`Daily mail limit reached for ${template} (cap ${cap})`);
        this.name = 'DailyMailLimitError';
    }
}

export const isPriorityTemplate = (template: MailTemplate): boolean => {
    return PRIORITY_TEMPLATES.includes(template);
};

/** Verification emails may use the whole limit; everything else stops at 80% of it. */
export const dailyCapFor = (template: MailTemplate, limit: number): number => {
    return isPriorityTemplate(template) ? limit : Math.floor(limit * NORMAL_SHARE);
};

export const mailCounterKey = (now: Date): string => {
    return `mail:sent:${now.toISOString().slice(0, 10)}`;
};

/**
 * Takes one slot of today's (UTC) mail budget or throws DailyMailLimitError. Does nothing when
 * MAIL_DAILY_LIMIT is unset. A Redis outage lets mail through: a missed email costs more.
 */
export const claimDailyMailSlot = async (template: MailTemplate): Promise<void> => {
    const limit = env.MAIL_DAILY_LIMIT;

    if (limit === undefined) {
        return;
    }

    const cap = dailyCapFor(template, limit);
    let claimed: unknown;

    try {
        claimed = await redis.eval(
            CLAIM_SLOT_LUA,
            1,
            mailCounterKey(new Date()),
            cap,
            COUNTER_TTL_SECONDS,
        );
    } catch (error) {
        logger.warn({ err: error, template }, 'Mail counter unavailable; sending anyway');
        return;
    }

    if (Number(claimed) !== 1) {
        logger.warn({ template, cap }, 'Daily mail limit reached; email skipped');
        throw new DailyMailLimitError(template, cap);
    }
};
