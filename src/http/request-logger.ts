import type { Request, Response } from 'express';
import type { LevelWithSilent, Logger, SerializedRequest, SerializedResponse } from 'pino';
import { pinoHttp } from 'pino-http';

const PROBE_PATHS = new Set(['/health', '/ready']);

// SSE tickets travel in the query string; they are single-use but must never reach log storage.
const TICKET_QUERY_PARAM = /([?&]ticket=)[^&#]*/gi;

export const redactTicket = (url: string): string =>
    url.replace(TICKET_QUERY_PARAM, '$1[Redacted]');

const levelFor = (statusCode: number, error?: Error): LevelWithSilent => {
    if (error || statusCode >= 500) {
        return 'error';
    }

    return statusCode >= 400 ? 'warn' : 'info';
};

export const createRequestLogger = (logger: Logger) =>
    pinoHttp<Request, Response>({
        logger,
        genReqId: (_req, res) => res.locals.requestId,
        // Orchestrator probes hit these every few seconds and would drown real traffic.
        autoLogging: { ignore: (req) => PROBE_PATHS.has(req.path) },
        customLogLevel: (_req, res, error) => levelFor(res.statusCode, error),
        serializers: {
            req: (req: SerializedRequest) => ({
                id: req.id,
                method: req.method,
                url: redactTicket(req.url),
                remoteAddress: req.remoteAddress,
            }),
            res: (res: SerializedResponse) => ({ statusCode: res.statusCode }),
        },
    });
