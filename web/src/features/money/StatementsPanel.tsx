import { Download, FileText } from 'lucide-react';
import { useState } from 'react';

import { Button } from '../../components/Button';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { SelectField } from '../../components/SelectField';
import { api } from '../../lib/apiClient';
import { recentStatementMonths } from './moneyFormat';
import { usePdfDownload } from './usePdfDownload';

export interface Counterparty {
    id: string;
    name: string;
}

interface StatementsPanelProps {
    counterparties: Counterparty[];
    counterpartyLabel: 'Operator' | 'Carrier';
}

/** Monthly statements: reading one never generates it, so a missing month is a normal empty state. */
export function StatementsPanel({ counterparties, counterpartyLabel }: StatementsPanelProps) {
    const [months] = useState(() => recentStatementMonths(Date.now()));
    // Last month by default: the scheduled job closes a month on the 1st of the next one
    const [month, setMonth] = useState(months[1]?.value ?? months[0]?.value ?? '');
    const [pickedId, setPickedId] = useState<string | null>(null);
    const { state, start, reset } = usePdfDownload();
    const counterpartyId = pickedId ?? counterparties[0]?.id ?? null;
    const monthLabel = months.find((item) => item.value === month)?.label ?? month;

    function download(): void {
        if (counterpartyId === null) {
            return;
        }

        void start(() =>
            api.get('/api/v1/statements', { query: { counterpartyOrgId: counterpartyId, month } }),
        );
    }

    return (
        <section aria-label="Monthly statements" className="flex flex-col gap-3">
            <h2 className="text-title font-semibold">Monthly statements</h2>
            <div className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4 shadow-sm">
                {counterparties.length === 0 ? (
                    <p className="text-body text-ink-2">
                        Statements appear once you have a balance with{' '}
                        {counterpartyLabel === 'Operator' ? 'an operator' : 'a carrier'}.
                    </p>
                ) : (
                    <div className="flex flex-wrap items-end gap-3">
                        <SelectField
                            label={counterpartyLabel}
                            value={counterpartyId ?? ''}
                            onChange={(event) => {
                                setPickedId(event.target.value);
                                reset();
                            }}
                        >
                            {counterparties.map((item) => (
                                <option key={item.id} value={item.id}>
                                    {item.name}
                                </option>
                            ))}
                        </SelectField>
                        <SelectField
                            label="Month (India time)"
                            value={month}
                            onChange={(event) => {
                                setMonth(event.target.value);
                                reset();
                            }}
                        >
                            {months.map((item) => (
                                <option key={item.value} value={item.value}>
                                    {item.label}
                                </option>
                            ))}
                        </SelectField>
                        <Button
                            variant="secondary"
                            isLoading={state.phase === 'working'}
                            onClick={download}
                            icon={<Download className="size-4" aria-hidden="true" />}
                        >
                            Download statement
                        </Button>
                    </div>
                )}

                {state.phase === 'missing' && (
                    <div className="flex flex-col items-center px-6 py-8 text-center">
                        <FileText className="size-6 text-ink-3" aria-hidden="true" />
                        <p className="mt-3 text-title font-medium text-ink-1">
                            No statement for {monthLabel}
                        </p>
                        <p className="mt-1 text-body text-ink-2">
                            Statements are generated on the 1st of each month (India time) for
                            operators on the Pro plan. Try another month.
                        </p>
                    </div>
                )}
                {state.phase === 'failed' && <ApiErrorAlert error={state.error} />}
                {state.phase === 'gave-up' && (
                    <FormAlert tone="warning" title="The statement is taking longer than usual." />
                )}
            </div>
        </section>
    );
}
