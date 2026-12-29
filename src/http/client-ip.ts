import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP, isIPv6 } from 'node:net';

import type { Request } from 'express';

import { env } from '../config/env.js';

export const EDGE_SECRET_HEADER = 'X-Edge-Secret';
export const EDGE_CLIENT_IP_HEADER = 'X-Edge-Client-IP';

const IPV6_GROUPS = 8;
const IPV4_MAPPED_MARKER = 0xffff;

const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

const isTrustedEdge = (presented: string | undefined, secret: string | undefined): boolean => {
    if (presented === undefined || secret === undefined) {
        return false;
    }

    // timingSafeEqual needs equal lengths; hashing both sides first guarantees that.
    return timingSafeEqual(sha256(presented), sha256(secret));
};

/** The eight 16-bit groups of a valid IPv6 address, however it was written. */
const parseIpv6Groups = (address: string): number[] => {
    const withoutZone = address.split('%')[0] ?? address;
    const lastColon = withoutZone.lastIndexOf(':');
    const tail = withoutZone.slice(lastColon + 1);
    let hexOnly = withoutZone;

    // An embedded IPv4 tail (::ffff:1.2.3.4) stands for the last two groups.
    if (tail.includes('.')) {
        const [a = 0, b = 0, c = 0, d = 0] = tail.split('.').map(Number);
        const high = (a * 256 + b).toString(16);
        const low = (c * 256 + d).toString(16);
        hexOnly = `${withoutZone.slice(0, lastColon + 1)}${high}:${low}`;
    }

    const [before = '', after = ''] = hexOnly.split('::');
    const head = before === '' ? [] : before.split(':');
    const rest = after === '' ? [] : after.split(':');
    // `::` may appear once and stands for however many zero groups are missing.
    const zeros = new Array<string>(IPV6_GROUPS - head.length - rest.length).fill('0');

    return [...head, ...zeros, ...rest].map((group) => Number.parseInt(group, 16));
};

/**
 * What one visitor counts as in a rate limit. A home or office IPv6 line owns a whole /64, so
 * keying by full address would give it a new allowance for every address it picks.
 */
export const rateLimitAddress = (address: string): string => {
    if (!isIPv6(address)) {
        return address;
    }

    const groups = parseIpv6Groups(address);
    const [sixth = 0, high = 0, low = 0] = groups.slice(5);
    const isMappedIpv4 =
        groups.slice(0, 5).every((group) => group === 0) && sixth === IPV4_MAPPED_MARKER;

    if (isMappedIpv4) {
        return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
    }

    const network = groups.slice(0, 4).map((group) => group.toString(16));
    return `${network.join(':')}::/64`;
};

/**
 * The address rate limits are counted against. Behind the edge proxy every request reaches us
 * from the proxy's own address, so it forwards the visitor's. Without the shared secret that
 * header is just something any client could type, and req.ip is used instead.
 */
export const clientIp = (
    req: Request,
    secret: string | undefined = env.EDGE_PROXY_SECRET,
): string => {
    const forwarded = req.get(EDGE_CLIENT_IP_HEADER);

    if (
        forwarded !== undefined &&
        isIP(forwarded) !== 0 &&
        isTrustedEdge(req.get(EDGE_SECRET_HEADER), secret)
    ) {
        return forwarded;
    }

    return req.ip ?? 'unknown';
};
