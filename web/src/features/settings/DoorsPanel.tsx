import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, CircleSlash, Pencil, Plus, Warehouse } from 'lucide-react';
import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { Button } from '../../components/Button';
import { DataTable } from '../../components/DataTable';
import type { DataTableColumn } from '../../components/DataTable';
import { DoorTypeChip } from '../../components/DoorTypeChip';
import type { DoorType } from '../../components/DoorTypeChip';
import { ApiErrorAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { isPlanLimitError, PlanLimitNotice } from '../../components/PlanLimitNotice';
import { SelectField } from '../../components/SelectField';
import { Switch } from '../../components/Switch';
import { TextField } from '../../components/TextField';
import { api, fieldError } from '../../lib/apiClient';
import { facilityKeys, useDoors } from './facilityQueries';
import type { Door, Facility } from './facilityQueries';

interface DoorsPanelProps {
    facility: Facility;
    canEdit: boolean;
}

interface DoorToggle {
    door: Door;
    isActive: boolean;
}

// Mirrors dock_doors_code_format_check after the same trim + upper-case the API applies
const DOOR_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,9}$/;
const DOOR_CODE_MESSAGE = 'Use 1 to 10 letters, digits or dashes, starting with a letter or digit.';
const BADGE_CLASSES =
    'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-label font-semibold';

function normalizeDoorCode(code: string): string {
    return code.trim().toUpperCase();
}

function DoorStatusBadge({ isActive }: { isActive: boolean }) {
    if (isActive) {
        return (
            <span className={`${BADGE_CLASSES} border-at-dock-line bg-at-dock-subtle text-at-dock`}>
                <CircleCheck className="size-3.5" aria-hidden="true" />
                Active
            </span>
        );
    }

    return (
        <span
            className={`${BADGE_CLASSES} border-dashed border-cancelled-line bg-cancelled-subtle text-cancelled`}
        >
            <CircleSlash className="size-3.5" aria-hidden="true" />
            Inactive
        </span>
    );
}

function MutationError({ error }: { error: unknown }) {
    if (isPlanLimitError(error)) {
        return <PlanLimitNotice error={error} />;
    }

    return <ApiErrorAlert error={error} />;
}

function AddDoorForm({ facilityId, onAdded }: { facilityId: string; onAdded: () => void }) {
    const [code, setCode] = useState('');
    const [doorType, setDoorType] = useState<DoorType>('DRY');
    const [codeError, setCodeError] = useState<string | undefined>(undefined);

    const mutation = useMutation({
        mutationFn: (body: { code: string; doorType: DoorType }) =>
            api.post('/api/v1/facilities/{fid}/doors', { pathParams: { fid: facilityId }, body }),
        onSuccess: () => {
            setCode('');
            onAdded();
        },
    });

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const normalized = normalizeDoorCode(code);

        if (!DOOR_CODE_PATTERN.test(normalized)) {
            setCodeError(DOOR_CODE_MESSAGE);
            return;
        }

        setCodeError(undefined);
        mutation.mutate({ code: normalized, doorType });
    }

    return (
        <div className="flex flex-col gap-3">
            <form
                noValidate
                onSubmit={handleSubmit}
                className="flex flex-wrap items-start gap-3 rounded-lg border border-line bg-surface p-4 shadow-sm"
            >
                <TextField
                    label="New door code"
                    value={code}
                    placeholder="D13"
                    maxLength={10}
                    onChange={(event) => setCode(event.target.value.toUpperCase())}
                    error={codeError ?? fieldError(mutation.error, 'code')}
                    className="w-40"
                    inputClassName="font-mono"
                />
                <SelectField
                    label="Door type"
                    value={doorType}
                    onChange={(event) =>
                        setDoorType(event.target.value === 'REEFER' ? 'REEFER' : 'DRY')
                    }
                >
                    <option value="DRY">Dry</option>
                    <option value="REEFER">Cold-chain</option>
                </SelectField>
                <Button
                    type="submit"
                    className="mt-6.5"
                    isLoading={mutation.isPending}
                    icon={<Plus className="size-4" aria-hidden="true" />}
                >
                    Add door
                </Button>
            </form>
            <MutationError error={mutation.error} />
        </div>
    );
}

interface RenameDoorModalProps {
    facilityId: string;
    door: Door;
    onClose: () => void;
    onRenamed: () => void;
}

function RenameDoorModal({ facilityId, door, onClose, onRenamed }: RenameDoorModalProps) {
    const formId = useId();
    const [code, setCode] = useState(door.code);
    const [codeError, setCodeError] = useState<string | undefined>(undefined);

    const mutation = useMutation({
        mutationFn: (nextCode: string) =>
            api.patch('/api/v1/facilities/{fid}/doors/{doorId}', {
                pathParams: { fid: facilityId, doorId: door.id },
                body: { code: nextCode },
            }),
        onSuccess: onRenamed,
    });

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const normalized = normalizeDoorCode(code);

        if (!DOOR_CODE_PATTERN.test(normalized)) {
            setCodeError(DOOR_CODE_MESSAGE);
            return;
        }

        setCodeError(undefined);
        mutation.mutate(normalized);
    }

    return (
        <Modal
            title={`Rename door ${door.code}`}
            size="confirm"
            canDismiss={!mutation.isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button type="submit" form={formId} isLoading={mutation.isPending}>
                        Save name
                    </Button>
                </>
            }
        >
            <form id={formId} noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
                <TextField
                    label="Door code"
                    value={code}
                    maxLength={10}
                    onChange={(event) => setCode(event.target.value.toUpperCase())}
                    error={codeError ?? fieldError(mutation.error, 'code')}
                    hint="Existing appointments keep their door; only the label changes."
                    inputClassName="font-mono"
                />
                <ApiErrorAlert error={mutation.error} />
            </form>
        </Modal>
    );
}

export function DoorsPanel({ facility, canEdit }: DoorsPanelProps) {
    const queryClient = useQueryClient();
    const doorsQuery = useDoors(facility.id);
    const [renaming, setRenaming] = useState<Door | null>(null);
    const doors = doorsQuery.data?.items;
    const activeCount = (doors ?? []).filter((door) => door.isActive).length;

    function refreshDoors(): void {
        void queryClient.invalidateQueries({ queryKey: facilityKeys.doors(facility.id) });
        // Board lanes and the move-door picker both read this list
        void queryClient.invalidateQueries({ queryKey: ['yard-board'] });
    }

    const toggle = useMutation({
        mutationFn: ({ door, isActive }: DoorToggle) =>
            api.patch('/api/v1/facilities/{fid}/doors/{doorId}', {
                pathParams: { fid: facility.id, doorId: door.id },
                body: { isActive },
            }),
        onSuccess: refreshDoors,
    });

    const columns: DataTableColumn<Door>[] = [
        {
            key: 'code',
            header: 'Door',
            cellClassName: 'font-mono font-semibold',
            render: (door) => door.code,
        },
        {
            key: 'type',
            header: 'Type',
            render: (door) => <DoorTypeChip doorType={door.doorType} />,
        },
        {
            key: 'status',
            header: 'Status',
            render: (door) => {
                if (!canEdit) {
                    return <DoorStatusBadge isActive={door.isActive} />;
                }

                const isSaving = toggle.isPending && toggle.variables?.door.id === door.id;

                return (
                    <Switch
                        checked={door.isActive}
                        label="Active"
                        accessibleLabel={`Door ${door.code} active`}
                        disabled={isSaving}
                        onChange={(isActive) => toggle.mutate({ door, isActive })}
                    />
                );
            },
        },
    ];

    if (canEdit) {
        columns.push({
            key: 'actions',
            header: 'Actions',
            align: 'right',
            render: (door) => (
                <Button
                    variant="ghost"
                    className="h-8 px-2"
                    aria-label={`Rename door ${door.code}`}
                    icon={<Pencil className="size-4" aria-hidden="true" />}
                    onClick={() => setRenaming(door)}
                >
                    Rename
                </Button>
            ),
        });
    }

    return (
        <section className="flex flex-col gap-3">
            <div>
                <h2 className="text-title font-semibold">Dock doors</h2>
                <p className="mt-1 text-meta text-ink-3 tabular-nums">
                    {activeCount} active of {doors?.length ?? 0}. A deactivated door keeps its
                    appointments but takes no new bookings.
                </p>
            </div>

            {canEdit && <AddDoorForm facilityId={facility.id} onAdded={refreshDoors} />}
            <MutationError error={toggle.error} />

            <DataTable
                label="Dock doors"
                columns={columns}
                rows={doors}
                rowKey={(door) => door.id}
                isLoading={doorsQuery.isPending}
                error={doorsQuery.error}
                onRetry={() => void doorsQuery.refetch()}
                empty={{
                    icon: Warehouse,
                    title: 'No dock doors yet',
                    message: canEdit
                        ? 'Add the first door above; it appears as a lane on the Live Yard Board.'
                        : 'An operator admin adds dock doors here.',
                }}
            />

            {renaming !== null && (
                <RenameDoorModal
                    facilityId={facility.id}
                    door={renaming}
                    onClose={() => setRenaming(null)}
                    onRenamed={() => {
                        setRenaming(null);
                        refreshDoors();
                    }}
                />
            )}
        </section>
    );
}
