import { Wallet } from 'lucide-react';
import { useSearchParams } from 'react-router';

import { Button } from '../../components/Button';
import { DataTable } from '../../components/DataTable';
import type { DataTableColumn } from '../../components/DataTable';
import { Money } from '../../components/Money';
import { LedgerEntriesPanel } from './LedgerEntriesPanel';
import { useBalances } from './moneyQueries';
import type { Balance } from './moneyQueries';
import { PaymentsTable } from './PaymentsTable';
import { StatementsPanel } from './StatementsPanel';

function buildBalanceColumns(
    onShowLines: (carrierOrgId: string) => void,
): DataTableColumn<Balance>[] {
    return [
        { key: 'carrier', header: 'Carrier', render: (row) => row.carrierName },
        {
            key: 'balance',
            header: 'Balance (₹)',
            align: 'right',
            render: (row) => <Money paise={row.balancePaise} />,
        },
        {
            key: 'lines',
            header: 'Ledger',
            align: 'right',
            render: (row) => (
                <Button variant="ghost" onClick={() => onShowLines(row.carrierOrgId)}>
                    View lines
                </Button>
            ),
        },
    ];
}

export function OperatorLedgerPage() {
    const balances = useBalances();
    const [searchParams, setSearchParams] = useSearchParams();
    const items = balances.data?.items;
    const carriers = (items ?? []).map((item) => ({
        id: item.carrierOrgId,
        name: item.carrierName,
    }));
    // ?carrier= keeps the selection on reload; without it the first carrier is shown
    const requestedId = searchParams.get('carrier');
    const selectedCarrierId =
        carriers.find((carrier) => carrier.id === requestedId)?.id ?? carriers[0]?.id ?? null;

    function selectCarrier(carrierOrgId: string): void {
        setSearchParams((current) => {
            const next = new URLSearchParams(current);
            next.set('carrier', carrierOrgId);
            return next;
        });
    }

    return (
        <div className="mx-auto flex max-w-6xl flex-col gap-8">
            <div>
                <h1 className="text-page font-semibold">Ledger & statements</h1>
                <p className="mt-1 text-body text-ink-2">
                    What each carrier owes you, the journal lines behind it, payments received and
                    monthly statements
                </p>
            </div>

            <section aria-label="Carrier balances" className="flex flex-col gap-3">
                <h2 className="text-title font-semibold">Carrier balances</h2>
                <DataTable
                    label="Carrier balances"
                    columns={buildBalanceColumns(selectCarrier)}
                    rows={items}
                    rowKey={(row) => row.carrierOrgId}
                    isLoading={balances.isPending}
                    error={balances.error}
                    onRetry={() => void balances.refetch()}
                    selectedKey={selectedCarrierId}
                    empty={{
                        icon: Wallet,
                        title: 'No balances yet',
                        message: 'Carrier balances appear after the first charge is posted.',
                    }}
                />
            </section>

            <LedgerEntriesPanel
                carriers={carriers}
                carrierOrgId={selectedCarrierId}
                onCarrierChange={selectCarrier}
            />

            <PaymentsTable counterparty="carrier" />

            <StatementsPanel counterparties={carriers} counterpartyLabel="Carrier" />
        </div>
    );
}
