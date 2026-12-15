import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Package, Snowflake } from 'lucide-react';
import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { Button } from '../../components/Button';
import type { DoorType } from '../../components/DoorTypeChip';
import { Modal } from '../../components/Modal';
import { SelectField } from '../../components/SelectField';
import { TextField } from '../../components/TextField';
import { api, ApiError, fieldError, newIdempotencyKey } from '../../lib/apiClient';
import type { Facility } from '../settings/facilityQueries';
import { ActionErrorAlert } from './ActionErrorAlert';
import { appointmentKeys } from './appointmentQueries';
import type { Appointment, CarrierSummary, WalkInBody } from './appointmentRules';
import { CarrierCombobox } from './CarrierCombobox';

interface WalkInDialogProps {
    facilities: Facility[];
    defaultFacilityId: string | null;
    onClose: () => void;
    onCreated: (appointment: Appointment) => void;
}

interface WalkInRequest {
    facilityId: string;
    body: WalkInBody;
}

interface WalkInErrors {
    carrier?: string;
    palletCount?: string;
    loadReference?: string;
}

const DOOR_TYPE_OPTIONS: { value: DoorType; label: string }[] = [
    { value: 'DRY', label: 'Dry' },
    { value: 'REEFER', label: 'Cold-chain' },
];

const PALLET_PATTERN = /^\d{1,2}$/;
// Printable ASCII, 1-40 characters: the same rule the API applies to load references
const LOAD_REFERENCE_PATTERN = /^[\x20-\x7E]{1,40}$/;

/**
 * A 4xx is the server's final, stored answer for this key: sending the same key again would only
 * replay it. Network errors and 5xx leave the outcome unknown, so those keep the key for a safe retry.
 */
function isFinalAnswer(error: unknown): boolean {
    if (!(error instanceof ApiError) || error.status < 400 || error.status >= 500) {
        return false;
    }

    const code: string = error.code;
    const outcomeUnknown = code === 'REQUEST_IN_PROGRESS' || code === 'IDEMPOTENCY_KEY_REUSED';

    return !outcomeUnknown && error.status !== 401 && error.status !== 429;
}

function validate(
    carrier: CarrierSummary | null,
    palletText: string,
    loadReference: string,
): WalkInErrors {
    const errors: WalkInErrors = {};
    const pallets = Number(palletText.trim());

    if (carrier === null) {
        errors.carrier = 'Pick a carrier from the search results.';
    }

    if (!PALLET_PATTERN.test(palletText.trim()) || pallets < 1 || pallets > 99) {
        errors.palletCount = 'Enter a whole number from 1 to 99.';
    }

    if (!LOAD_REFERENCE_PATTERN.test(loadReference.trim())) {
        errors.loadReference = 'Use 1 to 40 printable characters.';
    }

    return errors;
}

export function WalkInDialog({
    facilities,
    defaultFacilityId,
    onClose,
    onCreated,
}: WalkInDialogProps) {
    const queryClient = useQueryClient();
    const formId = useId();
    // This component mounts each time the dialog opens, so one key covers one walk-in: a double
    // click and the client's silent 401 refresh-and-retry both resend it and get a replay
    const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
    const [facilityId, setFacilityId] = useState(defaultFacilityId ?? facilities[0]?.id ?? '');
    const [carrier, setCarrier] = useState<CarrierSummary | null>(null);
    const [doorType, setDoorType] = useState<DoorType>('DRY');
    const [slotCount, setSlotCount] = useState('1');
    const [palletText, setPalletText] = useState('');
    const [loadReference, setLoadReference] = useState('');
    const [errors, setErrors] = useState<WalkInErrors>({});

    const facility = facilities.find((item) => item.id === facilityId) ?? null;
    const slotChoices = Array.from({ length: facility?.maxSlotsPerBooking ?? 1 }, (_, i) => i + 1);

    const mutation = useMutation({
        mutationFn: ({ facilityId: fid, body }: WalkInRequest) =>
            api.post('/api/v1/facilities/{fid}/walk-ins', {
                pathParams: { fid },
                body,
                idempotencyKey,
            }),
        onSuccess: (appointment) => {
            void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
            void queryClient.invalidateQueries({ queryKey: ['yard-board'] });
            onCreated(appointment);
        },
        onError: (error) => {
            if (isFinalAnswer(error)) {
                setIdempotencyKey(newIdempotencyKey());
            }
        },
    });

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const nextErrors = validate(carrier, palletText, loadReference);
        setErrors(nextErrors);

        if (Object.keys(nextErrors).length > 0 || carrier === null || facility === null) {
            return;
        }

        mutation.mutate({
            facilityId: facility.id,
            body: {
                carrierOrgId: carrier.id,
                doorType,
                slotCount: Number(slotCount),
                palletCount: Number(palletText.trim()),
                loadReference: loadReference.trim(),
            },
        });
    }

    return (
        <Modal
            title="Check in a walk-in"
            size="form"
            canDismiss={!mutation.isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button type="submit" form={formId} isLoading={mutation.isPending}>
                        Check in walk-in
                    </Button>
                </>
            }
        >
            <form id={formId} noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
                <p className="text-body text-ink-2">
                    The truck gets the first free door of its type from the current slot and is
                    checked in straight away.
                </p>

                {facilities.length > 1 && (
                    <SelectField
                        label="Facility"
                        value={facilityId}
                        onChange={(event) => {
                            setFacilityId(event.target.value);
                            setSlotCount('1');
                        }}
                    >
                        {facilities.map((item) => (
                            <option key={item.id} value={item.id}>
                                {item.name}
                            </option>
                        ))}
                    </SelectField>
                )}

                <CarrierCombobox
                    selected={carrier}
                    onSelect={setCarrier}
                    error={errors.carrier ?? fieldError(mutation.error, 'carrierOrgId')}
                />

                <fieldset className="flex flex-col gap-1.5">
                    <legend className="mb-1.5 text-body font-medium text-ink-1">Door type</legend>
                    <div className="inline-flex w-fit items-center rounded-md border border-line bg-surface p-0.5">
                        {DOOR_TYPE_OPTIONS.map((option) => {
                            const isSelected = option.value === doorType;
                            const Icon = option.value === 'REEFER' ? Snowflake : Package;
                            const stateClass = isSelected
                                ? 'bg-active font-medium text-ink-1'
                                : 'text-ink-3 hover:bg-hover hover:text-ink-1';

                            return (
                                <button
                                    key={option.value}
                                    type="button"
                                    aria-pressed={isSelected}
                                    onClick={() => setDoorType(option.value)}
                                    className={`inline-flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-body ${stateClass}`}
                                >
                                    <Icon className="size-4" aria-hidden="true" />
                                    {option.label}
                                </button>
                            );
                        })}
                    </div>
                </fieldset>

                <div className="grid gap-4 sm:grid-cols-2">
                    <SelectField
                        label="Length"
                        value={slotCount}
                        onChange={(event) => setSlotCount(event.target.value)}
                    >
                        {slotChoices.map((count) => (
                            <option key={count} value={String(count)}>
                                {`${count} ${count === 1 ? 'slot' : 'slots'} · ${count * (facility?.slotMinutes ?? 0)} min`}
                            </option>
                        ))}
                    </SelectField>
                    <TextField
                        label="Pallets"
                        inputMode="numeric"
                        value={palletText}
                        onChange={(event) => setPalletText(event.target.value)}
                        error={errors.palletCount ?? fieldError(mutation.error, 'palletCount')}
                        inputClassName="tabular-nums"
                    />
                </div>

                <TextField
                    label="Load reference"
                    value={loadReference}
                    maxLength={40}
                    placeholder="PO-48213"
                    onChange={(event) => setLoadReference(event.target.value)}
                    error={errors.loadReference ?? fieldError(mutation.error, 'loadReference')}
                    inputClassName="font-mono"
                />

                <ActionErrorAlert error={mutation.error} timeZone={facility?.timezone ?? 'UTC'} />
            </form>
        </Modal>
    );
}
