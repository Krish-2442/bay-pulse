import { describe, expect, it } from 'vitest';

import { renderDepartureSummary } from '../../src/infra/mail/templates/departure-summary.js';
import {
    formatDuration,
    formatFacilityDateTime,
    formatInr,
    formatMonth,
} from '../../src/infra/mail/templates/format.js';
import { renderEmail } from '../../src/infra/mail/templates/index.js';
import { renderInvitation } from '../../src/infra/mail/templates/invitation.js';
import { assertWebUrl, escapeHtml } from '../../src/infra/mail/templates/layout.js';
import { renderMonthlyStatement } from '../../src/infra/mail/templates/monthly-statement.js';
import { renderVerifyEmail } from '../../src/infra/mail/templates/verify-email.js';
import { APP, departure, IST, STARTS_AT, TEMPLATE_CASES } from '../helpers/mail-fixtures.js';

describe('transactional email templates', () => {
    it.each(TEMPLATE_CASES)('renders $name as subject, plain text and HTML', (testCase) => {
        const email = renderEmail(testCase.message);

        expect(email.subject.length).toBeGreaterThan(10);
        expect(email.subject).not.toMatch(/[\r\n]/);
        expect(email.html.startsWith('<!doctype html>')).toBe(true);
        expect(email.html).toContain(`href="${escapeHtml(testCase.actionUrl)}"`);
        expect(email.text).toContain(testCase.actionUrl);
        // The plain-text part is for clients that cannot show HTML, so it must hold no markup.
        expect(email.text).not.toMatch(/<\/?[a-z][^>]*>/i);

        for (const fragment of testCase.expected) {
            expect(email.text).toContain(fragment);
            expect(email.html).toContain(escapeHtml(fragment));
        }
    });

    it('escapes user-supplied names in HTML and keeps the subject on one line', () => {
        const email = renderInvitation({
            organizationName: '<script>alert(1)</script>',
            inviterName: '"><img src=x onerror=alert(1)>\r\nBcc: victim@example.com',
            role: 'GATE_CLERK',
            acceptUrl: `${APP}/invitations/accept?token=xyz`,
        });

        expect(email.html).not.toContain('<script>');
        expect(email.html).not.toContain('<img');
        expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(email.html).toContain('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
        expect(email.text).toContain('<script>alert(1)</script>');
        expect(email.subject).not.toMatch(/[\r\n]/);
        expect(email.subject).toContain('Bcc: victim@example.com invited you');
    });

    it('escapes all five HTML-significant characters', () => {
        const escaped = escapeHtml(`<a href="x" title='y'>&</a>`);

        expect(escaped).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
    });

    it('links only to http(s) URLs and escapes query separators inside href', () => {
        const invite = {
            organizationName: 'Sahyadri Logistics',
            inviterName: 'Ravi Kulkarni',
            role: 'GATE_CLERK',
            acceptUrl: 'javascript:alert(1)',
        };

        expect(() => renderInvitation(invite)).toThrow(/Refusing to put a javascript: link/);
        expect(() => assertWebUrl('data:text/html,hello')).toThrow(/data:/);

        const email = renderVerifyEmail({
            displayName: 'Asha Patil',
            verifyUrl: `${APP}/verify-email?token=abc&next=%2Fyard`,
        });

        expect(email.html).toContain(
            'href="http://localhost:5173/verify-email?token=abc&amp;next=%2Fyard"',
        );
        expect(email.text).toContain('verify-email?token=abc&next=%2Fyard');
    });

    it('describes statement balances from each side of the relationship', () => {
        const statement = {
            counterpartyName: 'Sahyadri Logistics',
            month: '2026-11',
            statementsUrl: `${APP}/statements`,
        };

        const operatorOwed = renderMonthlyStatement({
            ...statement,
            recipient: 'OPERATOR',
            closingBalancePaise: 245_000,
        });
        const carrierCredit = renderMonthlyStatement({
            ...statement,
            recipient: 'CARRIER',
            closingBalancePaise: -50_000,
        });
        const settled = renderMonthlyStatement({
            ...statement,
            recipient: 'CARRIER',
            closingBalancePaise: 0,
        });

        expect(operatorOwed.text).toContain('Closing balance: ₹2,450.00 owed to you');
        expect(carrierCredit.text).toContain('Closing balance: ₹500.00 in credit to you');
        expect(settled.text).toContain('Closing balance: Settled, nothing outstanding');
    });

    it('leaves out zero charge lines on a departure with nothing to pay', () => {
        const email = renderDepartureSummary({ ...departure, lumperPaise: 0, detentionPaise: 0 });

        expect(email.text).toContain('Net for this visit: Nothing to pay for this visit');
        expect(email.text).not.toContain('Detention credit');
        expect(email.text).not.toContain('Unloading (lumper)');
    });
});

describe('email formatting helpers', () => {
    it('formats integer paise as rupees with Indian digit grouping', () => {
        expect(formatInr(0)).toBe('₹0.00');
        expect(formatInr(5)).toBe('₹0.05');
        expect(formatInr(100)).toBe('₹1.00');
        expect(formatInr(299_900)).toBe('₹2,999.00');
        expect(formatInr(12_345_678)).toBe('₹1,23,456.78');
        expect(formatInr(-50)).toBe('-₹0.50');
        expect(formatInr(-150_000)).toBe('-₹1,500.00');
        expect(formatInr(Number.MAX_SAFE_INTEGER)).toBe('₹9,00,71,99,25,47,409.91');
    });

    it('refuses money that is not a safe whole number of paise', () => {
        expect(() => formatInr(12.5)).toThrow(RangeError);
        expect(() => formatInr(Number.NaN)).toThrow(RangeError);
        expect(() => formatInr(Number.POSITIVE_INFINITY)).toThrow(RangeError);
        expect(() => formatInr(2 ** 53)).toThrow(RangeError);
    });

    it('shows instants in the facility time zone, never the server zone', () => {
        expect(formatFacilityDateTime(STARTS_AT, IST)).toMatch(/^Thu, 3 Dec, 2026, 2:30\spm IST$/);
        expect(formatFacilityDateTime(STARTS_AT, 'America/New_York')).toMatch(/4:00\sam/);
        expect(() => formatFacilityDateTime('not-a-date', IST)).toThrow(RangeError);
    });

    it('formats durations and billing months', () => {
        expect(formatDuration(45)).toBe('45 min');
        expect(formatDuration(120)).toBe('2 h');
        expect(formatDuration(245)).toBe('4 h 5 min');
        expect(formatMonth('2026-11')).toBe('November 2026');
        expect(() => formatMonth('2026-13')).toThrow(RangeError);
    });
});
