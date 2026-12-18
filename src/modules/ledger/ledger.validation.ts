import { z } from 'zod';

import {
    AppointmentEventType,
    EntryDirection,
    LedgerAccount,
} from '../../generated/prisma/enums.js';
import {
    dateRangeRule,
    idSchema,
    isOrderedRange,
    localDateSchema,
    pageOf,
    pageQuerySchema,
    timestampSchema,
} from '../../http/openapi/common.openapi.js';

export const ledgerQuerySchema = pageQuerySchema
    .extend({
        carrierOrgId: idSchema.optional().meta({
            description: 'Required for operators; carriers omit it and see every operator',
        }),
        from: localDateSchema.optional(),
        to: localDateSchema.optional(),
    })
    .refine(isOrderedRange, dateRangeRule);

export const balanceSchema = z
    .strictObject({
        operatorOrgId: idSchema,
        operatorName: z.string(),
        carrierOrgId: idSchema,
        carrierName: z.string(),
        balancePaise: z.int().meta({
            description: 'Positive = the carrier owes the operator; negative = carrier credit',
            example: 245000,
        }),
    })
    .meta({ id: 'Balance' });

export const balanceListSchema = z
    .strictObject({
        items: z.array(balanceSchema),
    })
    .meta({ id: 'BalanceList' });

export const ledgerEntrySchema = z
    .strictObject({
        id: idSchema,
        eventId: idSchema.meta({ description: 'Journal header shared by all lines of a journal' }),
        eventType: z.enum(AppointmentEventType),
        occurredAt: timestampSchema,
        appointmentId: idSchema,
        loadReference: z.string(),
        facilityName: z.string(),
        account: z.enum(LedgerAccount),
        direction: z.enum(EntryDirection),
        amountPaise: z.int().min(1),
    })
    .meta({ id: 'LedgerEntry' });

export const ledgerPageSchema = pageOf(ledgerEntrySchema).meta({ id: 'LedgerPage' });

// Same YYYY-MM form the statement job uses in its S3 key.
export const statementMonthSchema = z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM')
    .meta({ description: 'Calendar month in India time (YYYY-MM)', example: '2026-11' });

export const statementQuerySchema = z.strictObject({
    counterpartyOrgId: idSchema.meta({
        description: 'The carrier (for operators) or the operator (for carriers)',
    }),
    month: statementMonthSchema,
});

export type LedgerQuery = z.infer<typeof ledgerQuerySchema>;
export type StatementQuery = z.infer<typeof statementQuerySchema>;
export type Balance = z.infer<typeof balanceSchema>;
export type BalanceList = z.infer<typeof balanceListSchema>;
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;
export type LedgerPage = z.infer<typeof ledgerPageSchema>;
