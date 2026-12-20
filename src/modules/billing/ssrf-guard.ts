import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export interface ResolvedAddress {
    address: string;
    family: 4 | 6;
}

export interface UrlPolicy {
    requireHttps: boolean;
    allowLoopback: boolean;
}

/** A URL whose host resolved only to public addresses, IPv4 first. */
export interface WebhookTarget {
    url: URL;
    addresses: ResolvedAddress[];
}

export interface OutboundRequest {
    headers: Record<string, string>;
    body: string;
    timeoutMs: number;
}

export type LookupAll = (hostname: string) => Promise<ResolvedAddress[]>;

export type UnsafeUrlReason = 'INVALID_URL' | 'PROTOCOL' | 'CREDENTIALS' | 'UNRESOLVED' | 'BLOCKED';

export class UnsafeWebhookUrlError extends Error {
    readonly reason: UnsafeUrlReason;

    constructor(reason: UnsafeUrlReason, message: string) {
        super(message);
        this.name = 'UnsafeWebhookUrlError';
        this.reason = reason;
    }
}

const BLOCKED_IPV4: Array<[string, number]> = [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.168.0.0', 16],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
];

const BLOCKED_IPV6: Array<[string, number]> = [
    ['::', 128],
    ['::1', 128],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
];

const blocked = new BlockList();
const loopback = new BlockList();

for (const [network, prefix] of BLOCKED_IPV4) {
    blocked.addSubnet(network, prefix, 'ipv4');
}

for (const [network, prefix] of BLOCKED_IPV6) {
    blocked.addSubnet(network, prefix, 'ipv6');
}

loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

const ipType = (address: string): 'ipv4' | 'ipv6' | null => {
    const family = isIP(address);

    if (family === 4) {
        return 'ipv4';
    }

    if (family === 6) {
        return 'ipv6';
    }

    return null;
};

/**
 * Private, loopback, link-local (incl. the 169.254.169.254 metadata service), CGNAT, IPv6
 * unique-local and multicast. BlockList also matches IPv4-mapped IPv6 such as ::ffff:127.0.0.1.
 */
export const isBlockedAddress = (address: string): boolean => {
    const type = ipType(address);

    if (type === null) {
        return true;
    }

    return blocked.check(address, type);
};

export const isLoopbackAddress = (address: string): boolean => {
    const type = ipType(address);
    return type !== null && loopback.check(address, type);
};

const isAllowedAddress = (address: string, policy: UrlPolicy): boolean => {
    if (policy.allowLoopback && isLoopbackAddress(address)) {
        return true;
    }

    return !isBlockedAddress(address);
};

/** Loopback receivers and plain http only outside production, for tests and local demos. */
export const webhookUrlPolicy = (nodeEnv: string): UrlPolicy => {
    const isProduction = nodeEnv === 'production';
    return { requireHttps: isProduction, allowLoopback: !isProduction };
};

// Some hosts have no IPv6 egress, so a dual-stack receiver is tried over IPv4 first.
export const orderIpv4First = (addresses: ResolvedAddress[]): ResolvedAddress[] => {
    return [...addresses].sort((a, b) => a.family - b.family);
};

// URL keeps IPv6 literals in brackets ("[::1]"); DNS and TLS want the bare address.
const hostnameOf = (url: URL): string => url.hostname.replace(/^\[(.*)\]$/, '$1');

const resolveAll: LookupAll = async (hostname) => {
    const answers = await lookup(hostname, { all: true, order: 'verbatim' });

    return answers.map((answer): ResolvedAddress => ({
        address: answer.address,
        family: answer.family === 6 ? 6 : 4,
    }));
};

const parseUrl = (rawUrl: string, policy: UrlPolicy): URL => {
    let url: URL;

    try {
        url = new URL(rawUrl);
    } catch {
        throw new UnsafeWebhookUrlError('INVALID_URL', 'Not a valid URL');
    }

    const allowedProtocols = policy.requireHttps ? ['https:'] : ['https:', 'http:'];

    if (!allowedProtocols.includes(url.protocol)) {
        const message = policy.requireHttps ? 'Use an https:// URL' : 'Use an http(s):// URL';
        throw new UnsafeWebhookUrlError('PROTOCOL', message);
    }

    if (url.username !== '' || url.password !== '') {
        throw new UnsafeWebhookUrlError(
            'CREDENTIALS',
            'The URL must not contain a user or password',
        );
    }

    return url;
};

/**
 * Resolves the host once and refuses the URL if any answer is non-public. The caller must
 * connect to the returned addresses, never resolve again: a second lookup could be rebound.
 */
export const resolveWebhookTarget = async (
    rawUrl: string,
    policy: UrlPolicy,
    lookupAll: LookupAll = resolveAll,
): Promise<WebhookTarget> => {
    const url = parseUrl(rawUrl, policy);
    const hostname = hostnameOf(url);
    let addresses: ResolvedAddress[];

    if (isIP(hostname) !== 0) {
        addresses = [{ address: hostname, family: isIP(hostname) === 6 ? 6 : 4 }];
    } else {
        try {
            addresses = await lookupAll(hostname);
        } catch {
            throw new UnsafeWebhookUrlError('UNRESOLVED', `${hostname} does not resolve`);
        }
    }

    if (addresses.length === 0) {
        throw new UnsafeWebhookUrlError('UNRESOLVED', `${hostname} does not resolve`);
    }

    for (const resolved of addresses) {
        if (!isAllowedAddress(resolved.address, policy)) {
            const message = 'The URL must point to a public internet address';
            throw new UnsafeWebhookUrlError('BLOCKED', message);
        }
    }

    return { url, addresses: orderIpv4First(addresses) };
};

// Node asks with { all: true } when it races IPv4/IPv6 itself, so both answer shapes are served.
const pinnedLookup = (vetted: ResolvedAddress): LookupFunction => {
    return (_hostname, options, callback) => {
        if (options.all === true) {
            callback(null, [{ address: vetted.address, family: vetted.family }]);
            return;
        }

        callback(null, vetted.address, vetted.family);
    };
};

const postToAddress = (
    target: WebhookTarget,
    vetted: ResolvedAddress,
    request: OutboundRequest,
    signal: AbortSignal,
): Promise<number> => {
    const hostname = hostnameOf(target.url);
    const options: https.RequestOptions = {
        method: 'POST',
        headers: { ...request.headers, 'Content-Length': String(Buffer.byteLength(request.body)) },
        // The socket goes to the vetted IP while Host and the TLS name stay the real hostname,
        // so the certificate is still checked against that name.
        lookup: pinnedLookup(vetted),
        servername: isIP(hostname) === 0 ? hostname : undefined,
        // A fresh socket each time: a pooled one could still point at another address.
        agent: false,
        signal,
    };

    return new Promise((resolve, reject) => {
        const onResponse = (response: http.IncomingMessage): void => {
            // Redirects are never followed: any 3xx is returned as a plain status.
            response.resume();
            resolve(response.statusCode ?? 0);
        };

        const outgoing =
            target.url.protocol === 'https:'
                ? https.request(target.url, options, onResponse)
                : http.request(target.url, options, onResponse);

        outgoing.on('error', reject);
        outgoing.end(request.body);
    });
};

/**
 * POSTs to the vetted addresses in order until one answers with any HTTP status. Connection
 * errors move on to the next address; one shared deadline covers every attempt.
 */
export const sendToVettedTarget = async (
    target: WebhookTarget,
    request: OutboundRequest,
): Promise<number> => {
    const signal = AbortSignal.timeout(request.timeoutMs);
    let lastError: unknown = new Error('No vetted address to try');

    for (const vetted of target.addresses) {
        try {
            return await postToAddress(target, vetted, request, signal);
        } catch (error) {
            lastError = error;

            if (signal.aborted) {
                break;
            }
        }
    }

    throw lastError;
};
