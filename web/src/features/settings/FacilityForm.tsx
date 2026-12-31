import { useState } from 'react';
import type { FormEvent } from 'react';

import { Button } from '../../components/Button';
import { CurrencyInput } from '../../components/CurrencyInput';
import { ApiErrorAlert } from '../../components/FormAlert';
import { isPlanLimitError, PlanLimitNotice } from '../../components/PlanLimitNotice';
import { SelectField } from '../../components/SelectField';
import { TextField } from '../../components/TextField';
import { fieldError } from '../../lib/apiClient';
import { buildFacilityBody, SLOT_MINUTE_OPTIONS } from './facilityFormState';
import type {
    FacilityBody,
    FacilityField,
    FacilityFormErrors,
    FacilityFormValues,
} from './facilityFormState';

interface FacilityFormProps {
    initialValues: FacilityFormValues;
    readOnly: boolean;
    isSaving: boolean;
    error: unknown;
    submitLabel: string;
    onSubmit: (body: FacilityBody) => void;
    onEdit?: () => void;
    onCancel?: () => void;
}

interface NumberFieldSpec {
    field: FacilityField;
    label: string;
    hint: string;
}

const RULE_FIELDS: NumberFieldSpec[] = [
    { field: 'graceMinutes', label: 'Grace period (min)', hint: 'Late arrivals still check in.' },
    { field: 'freeMinutes', label: 'Free time (min)', hint: 'Detention starts after this.' },
    {
        field: 'lateCancelWindowMinutes',
        label: 'Late-cancel window (min)',
        hint: 'Carrier cancels inside it pay a fee.',
    },
    { field: 'maxDailyAppointments', label: 'Daily cap', hint: 'Bookings per local day.' },
];

const MONEY_FIELDS: NumberFieldSpec[] = [
    { field: 'detentionBlockPaise', label: 'Detention per 15 min', hint: 'Paid to the carrier.' },
    { field: 'lumperPalletPaise', label: 'Lumper per pallet', hint: 'Charged on departure.' },
    { field: 'noShowFeePaise', label: 'No-show fee', hint: 'Charged after the grace period.' },
    { field: 'lateCancelFeePaise', label: 'Late-cancel fee', hint: 'Carrier cancels only.' },
];

function SectionTitle({ children }: { children: string }) {
    return <h3 className="text-label font-semibold text-ink-3">{children}</h3>;
}

export function FacilityForm({
    initialValues,
    readOnly,
    isSaving,
    error,
    submitLabel,
    onSubmit,
    onEdit,
    onCancel,
}: FacilityFormProps) {
    const [values, setValues] = useState<FacilityFormValues>(initialValues);
    const [errors, setErrors] = useState<FacilityFormErrors>({});

    function setField(field: FacilityField, value: string): void {
        onEdit?.();
        setValues((current) => ({ ...current, [field]: value }));
    }

    // Client checks win; the server's field issues cover anything it rejects on its own
    function errorFor(field: FacilityField): string | undefined {
        return errors[field] ?? fieldError(error, field);
    }

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        if (readOnly || isSaving) {
            return;
        }

        const result = buildFacilityBody(values);
        setErrors(result.errors);

        if (result.body !== null) {
            onSubmit(result.body);
        }
    }

    return (
        <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-5">
            <fieldset disabled={readOnly || isSaving} className="flex flex-col gap-5">
                <SectionTitle>Basics</SectionTitle>
                <div className="grid gap-4 sm:grid-cols-2">
                    <TextField
                        label="Facility name"
                        value={values.name}
                        maxLength={120}
                        onChange={(event) => setField('name', event.target.value)}
                        error={errorFor('name')}
                    />
                    <TextField
                        label="Time zone (IANA)"
                        value={values.timezone}
                        placeholder="Asia/Kolkata"
                        onChange={(event) => setField('timezone', event.target.value)}
                        error={errorFor('timezone')}
                        hint="Every time on the board and in bookings uses this zone."
                    />
                </div>

                <SectionTitle>Hours and slots</SectionTitle>
                <div className="grid gap-4 sm:grid-cols-2">
                    <TextField
                        label="Opens at"
                        type="time"
                        value={values.opensAt}
                        onChange={(event) => setField('opensAt', event.target.value)}
                        error={errorFor('opensAt')}
                        inputClassName="tabular-nums"
                    />
                    <TextField
                        label="Closes at"
                        type="time"
                        value={values.closesAt}
                        onChange={(event) => setField('closesAt', event.target.value)}
                        error={errorFor('closesAt')}
                        inputClassName="tabular-nums"
                    />
                    <SelectField
                        label="Slot length"
                        value={values.slotMinutes}
                        onChange={(event) => setField('slotMinutes', event.target.value)}
                        error={errorFor('slotMinutes')}
                    >
                        {SLOT_MINUTE_OPTIONS.map((minutes) => (
                            <option key={minutes} value={String(minutes)}>
                                {minutes} minutes
                            </option>
                        ))}
                    </SelectField>
                    <TextField
                        label="Max slots per booking"
                        inputMode="numeric"
                        value={values.maxSlotsPerBooking}
                        onChange={(event) => setField('maxSlotsPerBooking', event.target.value)}
                        error={errorFor('maxSlotsPerBooking')}
                        hint="1 to 8 back-to-back slots."
                        inputClassName="tabular-nums"
                    />
                </div>

                <SectionTitle>Time rules</SectionTitle>
                <div className="grid gap-4 sm:grid-cols-2">
                    {RULE_FIELDS.map((spec) => (
                        <TextField
                            key={spec.field}
                            label={spec.label}
                            inputMode="numeric"
                            value={values[spec.field]}
                            onChange={(event) => setField(spec.field, event.target.value)}
                            error={errorFor(spec.field)}
                            hint={spec.hint}
                            inputClassName="tabular-nums"
                        />
                    ))}
                </div>

                <SectionTitle>Fees (₹)</SectionTitle>
                <div className="grid gap-4 sm:grid-cols-2">
                    {MONEY_FIELDS.map((spec) => (
                        <CurrencyInput
                            key={spec.field}
                            label={spec.label}
                            value={values[spec.field]}
                            onChange={(value) => setField(spec.field, value)}
                            error={errorFor(spec.field)}
                            hint={spec.hint}
                        />
                    ))}
                </div>
            </fieldset>

            {isPlanLimitError(error) ? (
                <PlanLimitNotice error={error} />
            ) : (
                <ApiErrorAlert error={error} />
            )}

            {!readOnly && (
                <div className="flex justify-end gap-2">
                    {onCancel !== undefined && (
                        <Button variant="secondary" disabled={isSaving} onClick={onCancel}>
                            Cancel
                        </Button>
                    )}
                    <Button type="submit" isLoading={isSaving}>
                        {submitLabel}
                    </Button>
                </div>
            )}
        </form>
    );
}
