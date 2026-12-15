import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from './Button';
import { ApiErrorAlert } from './FormAlert';

export interface DataTableColumn<Row> {
    key: string;
    header: string;
    align?: 'left' | 'right';
    // Identifiers pass font-mono, quantities pass tabular-nums
    cellClassName?: string;
    render: (row: Row) => ReactNode;
}

export interface EmptyState {
    icon: LucideIcon;
    title: string;
    message: string;
    action?: ReactNode;
}

interface DataTableProps<Row> {
    label: string;
    columns: DataTableColumn<Row>[];
    rows: Row[] | undefined;
    rowKey: (row: Row) => string;
    isLoading: boolean;
    error: unknown;
    onRetry: () => void;
    empty: EmptyState;
    selectedKey?: string | null;
    footer?: ReactNode;
}

const SKELETON_ROWS = [0, 1, 2, 3, 4];

function alignClass(align: 'left' | 'right' | undefined): string {
    return align === 'right' ? 'text-right' : 'text-left';
}

function EmptyBody({ empty }: { empty: EmptyState }) {
    const Icon = empty.icon;

    return (
        <div className="flex flex-col items-center px-6 py-12 text-center">
            <Icon className="size-6 text-ink-3" aria-hidden="true" />
            <p className="mt-3 text-title font-medium text-ink-1">{empty.title}</p>
            <p className="mt-1 text-body text-ink-2">{empty.message}</p>
            {empty.action !== undefined && <div className="mt-4">{empty.action}</div>}
        </div>
    );
}

/**
 * Kraft Ledger table card: sticky head, h-row / px-cell rows that follow the density switch,
 * table-stretch in compact mode, skeleton rows while loading, and an empty state that is never
 * shown for a failed query.
 */
export function DataTable<Row>({
    label,
    columns,
    rows,
    rowKey,
    isLoading,
    error,
    onRetry,
    empty,
    selectedKey = null,
    footer,
}: DataTableProps<Row>) {
    const showError = rows === undefined && !isLoading;
    const showEmpty = rows !== undefined && rows.length === 0;

    let body: ReactNode;

    if (showError) {
        body = (
            <div className="flex flex-col items-start gap-3 p-4">
                <ApiErrorAlert error={error} />
                <Button variant="secondary" onClick={onRetry}>
                    Retry
                </Button>
            </div>
        );
    } else if (showEmpty) {
        body = <EmptyBody empty={empty} />;
    } else {
        body = (
            <div className="max-h-[70dvh] overflow-auto">
                <table
                    aria-label={label}
                    aria-busy={isLoading}
                    className="table-stretch w-full border-separate border-spacing-0 text-body"
                >
                    <thead>
                        <tr>
                            {columns.map((column) => (
                                <th
                                    key={column.key}
                                    scope="col"
                                    className={`sticky top-0 z-10 border-b border-line bg-table-head px-cell py-2.5 text-label font-semibold whitespace-nowrap text-ink-3 ${alignClass(column.align)}`}
                                >
                                    {column.header}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {rows === undefined &&
                            SKELETON_ROWS.map((index) => (
                                <tr key={index} className="h-row">
                                    {columns.map((column) => (
                                        <td
                                            key={column.key}
                                            className="border-b border-line px-cell"
                                        >
                                            <div className="skeleton h-3 rounded-sm" />
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        {rows?.map((row) => {
                            const key = rowKey(row);
                            const rowTone = key === selectedKey ? 'bg-selected' : 'hover:bg-hover';

                            return (
                                <tr key={key} className={`h-row last:*:border-b-0 ${rowTone}`}>
                                    {columns.map((column) => (
                                        <td
                                            key={column.key}
                                            className={`border-b border-line px-cell ${alignClass(column.align)} ${column.cellClassName ?? ''}`}
                                        >
                                            {column.render(row)}
                                        </td>
                                    ))}
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        );
    }

    return (
        <section className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
            {body}
            {footer !== undefined && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-meta text-ink-3">
                    {footer}
                </div>
            )}
        </section>
    );
}
