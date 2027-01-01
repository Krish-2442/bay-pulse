import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Clock, Plus, Warehouse } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

import { Button } from '../../components/Button';
import { CopyableCode } from '../../components/CopyableCode';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { SelectField } from '../../components/SelectField';
import { api } from '../../lib/apiClient';
import { isOperatorAdmin } from '../auth/RouteGuards';
import { useSession } from '../auth/sessionStore';
import { zoneLabel } from '../yard-board/facilityTime';
import { DoorsPanel } from './DoorsPanel';
import { FacilityForm } from './FacilityForm';
import {
    changedFacilityFields,
    NEW_FACILITY_VALUES,
    valuesFromFacility,
} from './facilityFormState';
import type { FacilityBody, FacilityPatch } from './facilityFormState';
import { facilityKeys, useFacilities } from './facilityQueries';
import type { Facility } from './facilityQueries';

interface FacilityDetailsCardProps {
    facility: Facility;
    canEdit: boolean;
}

interface CreateFacilityModalProps {
    onClose: () => void;
    onCreated: (facility: Facility) => void;
}

function FacilityDetailsCard({ facility, canEdit }: FacilityDetailsCardProps) {
    const queryClient = useQueryClient();
    // A background refetch must not change which fields this admin actually edited.
    const [editor, setEditor] = useState({ baseline: facility, revision: 0 });
    const [unchanged, setUnchanged] = useState(false);

    const mutation = useMutation({
        mutationFn: (body: FacilityPatch) =>
            api.patch('/api/v1/facilities/{fid}', { pathParams: { fid: facility.id }, body }),
        onSuccess: (saved) => {
            setEditor((current) => ({ baseline: saved, revision: current.revision + 1 }));
            void queryClient.invalidateQueries({ queryKey: facilityKeys.all });
            // Opening hours and slot length move the board's hour axis
            void queryClient.invalidateQueries({ queryKey: ['yard-board'] });
        },
    });

    function save(body: FacilityBody): void {
        const changes = changedFacilityFields(editor.baseline, body);
        if (Object.keys(changes).length === 0) {
            mutation.reset();
            setUnchanged(true);
            return;
        }

        mutation.mutate(changes);
    }

    function clearFeedback(): void {
        setUnchanged(false);
        if (mutation.isSuccess) {
            mutation.reset();
        }
    }

    return (
        <section className="rounded-lg border border-line bg-surface shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
                <h2 className="text-title font-semibold">{facility.name}</h2>
                <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-sunken px-2.5 py-1 text-meta text-ink-2">
                    <Clock className="size-3.5" aria-hidden="true" />
                    {zoneLabel(facility.timezone, Date.now())}
                </span>
            </div>
            <div className="flex flex-col gap-5 p-5">
                <div className="flex flex-col gap-1.5">
                    <span className="text-body font-medium text-ink-1">Booking code</span>
                    <CopyableCode value={facility.bookingCode} label="booking code" />
                    <p className="text-meta text-ink-3">
                        Carriers enter this code to find the facility and book a slot.
                    </p>
                </div>
                {mutation.isSuccess && <FormAlert tone="success" title="Settings saved." />}
                {unchanged && <FormAlert tone="info" title="No changes to save." />}
                <FacilityForm
                    key={editor.revision}
                    initialValues={valuesFromFacility(editor.baseline)}
                    readOnly={!canEdit}
                    isSaving={mutation.isPending}
                    error={mutation.error}
                    submitLabel="Save settings"
                    onSubmit={save}
                    onEdit={clearFeedback}
                />
            </div>
        </section>
    );
}

function CreateFacilityModal({ onClose, onCreated }: CreateFacilityModalProps) {
    const queryClient = useQueryClient();

    const mutation = useMutation({
        mutationFn: (body: FacilityBody) => api.post('/api/v1/facilities', { body }),
        onSuccess: (facility) => {
            void queryClient.invalidateQueries({ queryKey: facilityKeys.all });
            onCreated(facility);
        },
    });

    return (
        <Modal title="New facility" size="form" canDismiss={!mutation.isPending} onClose={onClose}>
            <FacilityForm
                initialValues={NEW_FACILITY_VALUES}
                readOnly={false}
                isSaving={mutation.isPending}
                error={mutation.error}
                submitLabel="Create facility"
                onSubmit={(body) => mutation.mutate(body)}
                onCancel={onClose}
            />
        </Modal>
    );
}

function NoFacility({ canEdit }: { canEdit: boolean }) {
    const message = canEdit
        ? 'Create your first facility with its opening hours, slot length and fees.'
        : 'Facility settings belong to an operator organization; there is none to show for this account.';

    return (
        <section className="rounded-lg border border-line bg-surface shadow-sm">
            <div className="flex flex-col items-center px-6 py-12 text-center">
                <Warehouse className="size-6 text-ink-3" aria-hidden="true" />
                <p className="mt-3 text-title font-medium text-ink-1">No facilities yet</p>
                <p className="mt-1 text-body text-ink-2">{message}</p>
            </div>
        </section>
    );
}

export function FacilitySettingsPage() {
    const { user } = useSession();
    const [searchParams, setSearchParams] = useSearchParams();
    const [isCreateOpen, setIsCreateOpen] = useState(false);
    const facilitiesQuery = useFacilities();

    // The API is the real guard (403 for everyone else); this only hides controls that would fail
    const canEdit = user !== null && isOperatorAdmin(user);
    const facilities = facilitiesQuery.data?.items ?? [];
    const facilityId = searchParams.get('facility') ?? facilities[0]?.id ?? null;
    const facility = facilities.find((item) => item.id === facilityId) ?? null;

    function selectFacility(id: string): void {
        setSearchParams((current) => {
            const next = new URLSearchParams(current);
            next.set('facility', id);
            return next;
        });
    }

    if (facilitiesQuery.isPending) {
        return (
            <div className="mx-auto flex max-w-5xl flex-col gap-3" aria-busy="true">
                <div className="skeleton h-8 w-60 rounded-md" />
                <div className="skeleton h-64 rounded-lg" />
            </div>
        );
    }

    if (facilitiesQuery.isError) {
        return (
            <div className="mx-auto flex max-w-5xl flex-col items-start gap-3">
                <ApiErrorAlert error={facilitiesQuery.error} />
                <Button variant="secondary" onClick={() => void facilitiesQuery.refetch()}>
                    Retry
                </Button>
            </div>
        );
    }

    return (
        <div className="mx-auto flex max-w-5xl flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-page font-semibold">Facility settings</h1>
                    <p className="mt-1 text-body text-ink-2">
                        {canEdit
                            ? 'Opening hours, slot rules, fees and dock doors.'
                            : 'Read only: an operator admin changes these settings.'}
                    </p>
                </div>
                {canEdit && (
                    <Button
                        icon={<Plus className="size-4" aria-hidden="true" />}
                        onClick={() => setIsCreateOpen(true)}
                    >
                        New facility
                    </Button>
                )}
            </div>

            {facilities.length > 1 && (
                <SelectField
                    label="Facility"
                    value={facilityId ?? ''}
                    onChange={(event) => selectFacility(event.target.value)}
                    className="max-w-xs"
                >
                    {facilities.map((item) => (
                        <option key={item.id} value={item.id}>
                            {item.name}
                        </option>
                    ))}
                </SelectField>
            )}

            {facility === null ? (
                <NoFacility canEdit={canEdit} />
            ) : (
                <>
                    <FacilityDetailsCard key={facility.id} facility={facility} canEdit={canEdit} />
                    <DoorsPanel
                        key={`doors-${facility.id}`}
                        facility={facility}
                        canEdit={canEdit}
                    />
                </>
            )}

            {isCreateOpen && (
                <CreateFacilityModal
                    onClose={() => setIsCreateOpen(false)}
                    onCreated={(created) => {
                        setIsCreateOpen(false);
                        selectFacility(created.id);
                    }}
                />
            )}
        </div>
    );
}
