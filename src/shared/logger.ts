import pino, {
    type DestinationStream,
    type LevelWithSilent,
    type Logger,
    type LoggerOptions,
} from 'pino';

import { env } from '../config/env.js';

interface CreateLoggerOptions {
    level?: LevelWithSilent;
    destination?: DestinationStream;
}

const REDACT_PATHS = [
    'req.headers.authorization',
    'req.headers.cookie',
    'res.headers["set-cookie"]',
    'ticket',
    '*.ticket',
];

// pino-pretty is a dev dependency, so containers and CI (no TTY) always get raw JSON lines.
const usePrettyOutput = (): boolean =>
    env.NODE_ENV === 'development' && process.stdout.isTTY === true;

// Each pino transport is a worker thread plus a process 'exit' listener, so every named logger
// shares this one stream instead of spawning its own.
let prettyStream: DestinationStream | undefined;

const getPrettyStream = (): DestinationStream => {
    if (prettyStream === undefined) {
        const prettyOptions = { translateTime: 'SYS:HH:MM:ss.l', ignore: 'pid,hostname' };
        prettyStream = pino.transport({ target: 'pino-pretty', options: prettyOptions });
    }

    return prettyStream;
};

export const createLogger = (name: string, options: CreateLoggerOptions = {}): Logger => {
    const { level = env.LOG_LEVEL, destination } = options;

    const baseOptions: LoggerOptions = {
        name,
        level,
        redact: { paths: REDACT_PATHS },
        timestamp: pino.stdTimeFunctions.isoTime,
    };

    if (destination) {
        return pino(baseOptions, destination);
    }

    if (usePrettyOutput()) {
        return pino(baseOptions, getPrettyStream());
    }

    return pino(baseOptions);
};
