import { formatFacilityDateTime, formatFacilityTime } from './format.js';
import { renderContent, type RenderedEmail } from './layout.js';

// Instants travel as ISO strings, so the same data survives JSON in a BullMQ job unchanged.
export interface BookingConfirmationData {
    facilityName: string;
    timeZone: string;
    doorCode: string;
    doorType: 'DRY' | 'REEFER';
    startsAt: string;
    endsAt: string;
    loadReference: string;
    palletCount: number;
    graceMinutes: number;
    appointmentUrl: string;
}

export interface BookingConfirmationMessage {
    template: 'booking-confirmation';
    to: string;
    data: BookingConfirmationData;
}

export const doorLabel = (doorCode: string, doorType: 'DRY' | 'REEFER'): string => {
    if (doorType === 'REEFER') {
        return `${doorCode} (reefer)`;
    }

    return `${doorCode} (dry)`;
};

export const renderBookingConfirmation = (data: BookingConfirmationData): RenderedEmail => {
    const startsAt = formatFacilityDateTime(data.startsAt, data.timeZone);
    const endsAt = formatFacilityTime(data.endsAt, data.timeZone);

    return renderContent({
        subject: `Booking confirmed: ${data.loadReference} at ${data.facilityName}, ${startsAt}`,
        preheader: `Door ${data.doorCode}, ${startsAt}.`,
        heading: 'Your dock appointment is confirmed',
        paragraphs: [
            `${data.facilityName} has reserved door ${data.doorCode} for load ${data.loadReference}.`,
            `Check in at the gate no later than ${data.graceMinutes} minutes after the start ` +
                'time. After that the slot is released and the facility may charge a no-show fee.',
        ],
        details: [
            { label: 'Facility', value: data.facilityName },
            { label: 'Arrival window', value: `${startsAt} to ${endsAt}` },
            { label: 'Door', value: doorLabel(data.doorCode, data.doorType) },
            { label: 'Load reference', value: data.loadReference },
            { label: 'Pallets', value: String(data.palletCount) },
        ],
        action: { label: 'View appointment', url: data.appointmentUrl },
    });
};
