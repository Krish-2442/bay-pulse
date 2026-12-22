import { useMutation, useQueryClient } from '@tanstack/react-query';

import { Button } from '../../components/Button';
import { ApiErrorAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { api } from '../../lib/apiClient';
import { adminKeys } from './adminQueries';
import type { AdminOrganization } from './adminQueries';

interface OrganizationStatusDialogProps {
    organization: AdminOrganization;
    onClose: () => void;
}

export function OrganizationStatusDialog({ organization, onClose }: OrganizationStatusDialogProps) {
    const queryClient = useQueryClient();
    const isSuspending = organization.status === 'ACTIVE';
    const nextStatus = isSuspending ? 'SUSPENDED' : 'ACTIVE';

    const mutation = useMutation({
        mutationFn: () =>
            api.patch('/api/v1/admin/organizations/{id}', {
                pathParams: { id: organization.id },
                body: { status: nextStatus },
            }),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: adminKeys.organizations });
            onClose();
        },
    });

    const title = isSuspending ? 'Suspend organization' : 'Reactivate organization';

    return (
        <Modal
            title={title}
            size="confirm"
            canDismiss={!mutation.isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button
                        variant={isSuspending ? 'danger' : 'primary'}
                        isLoading={mutation.isPending}
                        onClick={() => mutation.mutate()}
                    >
                        {title}
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-3">
                <p className="text-body text-ink-2">
                    {isSuspending
                        ? `Every member of ${organization.name} is signed out right away and cannot sign in until you reactivate it. Their data is kept.`
                        : `Members of ${organization.name} can sign in again straight away.`}
                </p>
                <ApiErrorAlert error={mutation.error} />
            </div>
        </Modal>
    );
}
