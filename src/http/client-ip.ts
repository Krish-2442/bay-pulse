import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

import type { Request } from 'express';

import { env } from '../config/env.js';

export const EDGE_SECRET_HEADER = 'X-Edge-Secret';
export const EDGE_CLIENT_IP_HEADER = 'X-Edge-Client-IP';

const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

const isTrustedEdge = (presented: string | undefined, secret: string | undefined): boolean => {
    if (presented === undefined || secret === undefined) {
        return false;
    }

    // timingSafeEqual needs equal lengths; hashing both sides first guarantees that.
    return timingSafeEqual(sha256(presented), sha256(secret));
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
