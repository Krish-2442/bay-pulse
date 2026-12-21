import { BookOpen } from 'lucide-react';

import { Button } from '../../components/Button';
import { DataTable } from '../../components/DataTable';
import type { DataTableColumn } from '../../components/DataTable';
import { Money } from '../../components/Money';
import { SelectField } from '../../components/SelectField';
import { EVENT_LABELS } from '../appointments/appointmentRules';
import { formatIstDateTime, LEDGER_ACCOUNT_LABELS } from './moneyFormat';
import { useLedgerPages } from './moneyQueries';
import type { LedgerEntry } from './moneyQueries';
import type { Counterparty } from './StatementsPanel';

interface LedgerEntriesPanelProps {
    carriers: Counterparty[];
    carrierOrgId: string | null;
    onCarrierChange: (carrierOrgId: string) => void;
}

// Debit and credit get their own columns, the way a ledger is read, so no line relies on a sign
function amountIn(row: LedgerEntry, direction: LedgerEntry['direction']) {
    if (row.direction !== direction) {
        return null;
    }

    return <Money paise={row.amountPaise} />;
}

const COLUMNS: DataTableColumn<LedgerEntry>[] = [
    {
        key: 'when',
        header: 'Posted (IST)',
        cellClassName: 'tabular-nums whitespace-nowrap',
        render: (row) => formatIstDateTime(row.occurredAt),
    },
    {
        key: 'load',
        header: 'Load reference',
        cellClassName: 'font-mono',
        render: (row) => row.loadReference,
    },
    { key: 'facility', header: 'Facility', render: (row) => row.facilityName },
    { key: 'event', header: 'Event', render: (row) => EVENT_LABELS[row.eventType] },
    { key: 'account', header: 'Account', render: (row) => LEDGER_ACCOUNT_LABELS[row.account] },
    {
        key: 'debit',
        header: 'Debit (₹)',
        align: 'right',
        render: (row) => amountIn(row, 'DEBIT'),
    },
    {
        key: 'credit',
        header: 'Credit (₹)',
        align: 'right',
        render: (row) => amountIn(row, 'CREDIT'),
    },
];

/** Append-only journal lines for one carrier; every journal's debits equal its credits. */
export function LedgerEntriesPanel({
    carriers,
    carrierOrgId,
    onCarrierChange,
}: LedgerEntriesPanelProps) {
    const pages = useLedgerPages(carrierOrgId);
    const rows = pages.data?.pages.flatMap((page) => page.items);

    return (
        <section aria-label="Ledger lines" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 className="text-title font-semibold">Ledger lines</h2>
                {carriers.length > 0 && (
                    <SelectField
                        label="Carrier"
                        value={carrierOrgId ?? ''}
                        onChange={(event) => onCarrierChange(event.target.value)}
                    >
                        {carriers.map((carrier) => (
                            <option key={carrier.id} value={carrier.id}>
                                {carrier.name}
                            </option>
                        ))}
                    </SelectField>
                )}
            </div>
            <DataTable
                label="Ledger lines"
                columns={COLUMNS}
                rows={carrierOrgId === null ? [] : rows}
                rowKey={(row) => row.id}
                isLoading={carrierOrgId !== null && pages.isPending}
                error={pages.error}
                onRetry={() => void pages.refetch()}
                empty={{
                    icon: BookOpen,
                    title: carrierOrgId === null ? 'No carriers yet' : 'No ledger lines yet',
                    message:
                        carrierOrgId === null
                            ? 'Lines appear once a carrier books at one of your facilities.'
                            : 'Charges, credits and payments for this carrier appear here.',
                }}
                footer={
                    rows === undefined || rows.length === 0 || carrierOrgId === null ? undefined : (
                        <>
                            <span className="tabular-nums">Showing {rows.length} lines</span>
                            <Button
                                variant="secondary"
                                disabled={!pages.hasNextPage}
                                isLoading={pages.isFetchingNextPage}
                                onClick={() => void pages.fetchNextPage()}
                            >
                                {pages.hasNextPage ? 'Load more' : 'All loaded'}
                            </Button>
                        </>
                    )
                }
            />
        </section>
    );
}
