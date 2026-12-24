import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
    carrierAppointmentUrl,
    operatorLedgerUrl,
    yardBoardUrl,
} from '../../src/infra/mail/email-links.js';
import { renderEmail } from '../../src/infra/mail/templates/index.js';
import { TEMPLATE_CASES } from '../helpers/mail-fixtures.js';

const ROUTE_PATH = /\bpath: '([^']+)'/g;
const HREF = /href="([^"]+)"/g;

// The router is read as text because importing it would load every page and its styles. Each child
// path in router.tsx is written in full, so prefixing "/" gives the browser path. "*" is left out:
// it is the "Page not found" screen these links must never reach.
const readRoutes = (): string[] => {
    const source = readFileSync('web/src/router.tsx', 'utf8');
    const paths = [...source.matchAll(ROUTE_PATH)].map((match) => match[1] ?? '');

    return paths.filter((path) => path !== '*' && path !== '/').map((path) => `/${path}`);
};

const pathsLinkedFrom = (html: string): string[] => {
    return [...html.matchAll(HREF)].map((match) => new URL(match[1] ?? '').pathname);
};

describe('email links', () => {
    const routes = readRoutes();

    it.each(TEMPLATE_CASES)('$name links only to pages the web app has', ({ message }) => {
        const linked = pathsLinkedFrom(renderEmail(message).html);

        expect(linked.length).toBeGreaterThan(0);

        for (const path of linked) {
            expect(routes).toContain(path);
        }
    });

    it.each([
        {
            page: 'carrier-portal/CarrierAppointmentsPage.tsx',
            url: carrierAppointmentUrl('0193a1b2'),
        },
        { page: 'yard-board/YardBoardPage.tsx', url: yardBoardUrl('0193a1b5') },
        { page: 'money/OperatorLedgerPage.tsx', url: operatorLedgerUrl('0193a1b4') },
    ])('$page reads the query its email link carries', ({ page, url }) => {
        const source = readFileSync(`web/src/features/${page}`, 'utf8');
        const names = [...new URL(url).searchParams.keys()];

        expect(names).toHaveLength(1);
        expect(source).toContain(`searchParams.get('${names[0]}')`);
    });
});
