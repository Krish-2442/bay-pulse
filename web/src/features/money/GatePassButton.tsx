import { api } from '../../lib/apiClient';
import type { AppointmentStatus } from '../appointments/appointmentRules';
import { PdfDownloadButton } from './PdfDownloadButton';

interface GatePassButtonProps {
    appointmentId: string;
    status: AppointmentStatus;
}

// The API refuses a gate pass (409) once the truck has left or the booking ended
const GATE_PASS_STATUSES: readonly AppointmentStatus[] = ['CONFIRMED', 'CHECKED_IN', 'AT_DOOR'];

export function GatePassButton({ appointmentId, status }: GatePassButtonProps) {
    if (!GATE_PASS_STATUSES.includes(status)) {
        return null;
    }

    return (
        <section aria-label="Gate pass" className="flex flex-col gap-2">
            <h3 className="text-label font-semibold text-ink-3">Gate pass</h3>
            <PdfDownloadButton
                label="Download gate pass"
                request={() =>
                    api.get('/api/v1/appointments/{id}/gate-pass', {
                        pathParams: { id: appointmentId },
                    })
                }
            />
        </section>
    );
}
