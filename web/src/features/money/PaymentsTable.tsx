import { CreditCard } from 'lucide-react';

import { Button } from '../../components/Button';
import { DataTable } from '../../components/DataTable';
import type { DataTableColumn } from '../../components/DataTable';
import { Money } from '../../components/Money';
import { api } from '../../lib/apiClient';
import { formatIstDateTime, PAYMENT_METHOD_LABELS } from './moneyFormat';
import { usePaymentPages } from './moneyQueries';
import type { Payment } from './moneyQueries';
import { PaymentStatusBadge } from './PaymentStatusBadge';
import { PdfDownloadButton } from './PdfDownloadButton';

interface PaymentsTableProps {
    // Carriers see who they paid; operators see who paid them
    counterparty: 'operator' | 'carrier';
}

function buildColumns(
    counterparty: PaymentsTableProps['counterparty'],
): DataTableColumn<Payment>[] {
    return [
        {
            key: 'created',
            header: 'Started (IST)',
            cellClassName: 'tabular-nums whitespace-nowrap',
            render: (row) => formatIstDateTime(row.createdAt),
        },
        {
            key: 'counterparty',
            header: counterparty === 'operator' ? 'Operator' : 'Carrier',
            render: (row) => (counterparty === 'operator' ? row.operatorName : row.carrierName),
        },
        {
            key: 'amount',
            header: 'Amount (₹)',
            align: 'right',
            render: (row) => <Money paise={row.amountPaise} />,
        },
        {
            key: 'method',
            header: 'Method',
            render: (row) => (row.method === null ? '—' : PAYMENT_METHOD_LABELS[row.method]),
        },
        {
            key: 'status',
            header: 'Status',
            render: (row) => <PaymentStatusBadge status={row.status} />,
        },
        {
            key: 'order',
            header: 'Order ID',
            cellClassName: 'font-mono text-meta',
            render: (row) => row.gatewayOrderId,
        },
        {
            key: 'receipt',
            header: 'Receipt',
            render: (row) =>
                row.status === 'CAPTURED' ? (
                    <PdfDownloadButton
                        label="Receipt"
                        request={() =>
                            api.get('/api/v1/payments/{id}/receipt', { pathParams: { id: row.id } })
                        }
                    />
                ) : (
                    <span className="text-ink-3">—</span>
                ),
        },
    ];
}

export function PaymentsTable({ counterparty }: PaymentsTableProps) {
    const pages = usePaymentPages();
    const rows = pages.data?.pages.flatMap((page) => page.items);

    return (
        <section aria-label="Payments" className="flex flex-col gap-3">
            <h2 className="text-title font-semibold">
                {counterparty === 'operator' ? 'Payment history' : 'Payments received'}
            </h2>
            <DataTable
                label={counterparty === 'operator' ? 'Payment history' : 'Payments received'}
                columns={buildColumns(counterparty)}
                rows={rows}
                rowKey={(row) => row.id}
                isLoading={pages.isPending}
                error={pages.error}
                onRetry={() => void pages.refetch()}
                empty={{
                    icon: CreditCard,
                    title: 'No payments yet',
                    message:
                        counterparty === 'operator'
                            ? 'Payments you make to operators appear here with their receipts.'
                            : 'Payments carriers make to you appear here with their receipts.',
                }}
                footer={
                    rows === undefined || rows.length === 0 ? undefined : (
                        <>
                            <span className="tabular-nums">Showing {rows.length} payments</span>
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
