import { formatFacilityDateTime } from './format.js';
import { renderContent, type RenderedEmail } from './layout.js';

export interface AppointmentReminderData {
    facilityName: string;
    timeZone: string;
    doorCode: string;
    startsAt: string;
    loadReference: string;
    graceMinutes: number;
    appointmentUrl: string;
}

export interface AppointmentReminderMessage {
    template: 'appointment-reminder';
    to: string;
    data: AppointmentReminderData;
}

export const renderAppointmentReminder = (data: AppointmentReminderData): RenderedEmail => {
    const startsAt = formatFacilityDateTime(data.startsAt, data.timeZone);

    return renderContent({
        subject: `Reminder: ${data.loadReference} at ${data.facilityName}, ${startsAt}`,
        preheader: `Door ${data.doorCode}. Check in within ${data.graceMinutes} minutes of the start.`,
        heading: 'Your dock appointment starts in about 2 hours',
        paragraphs: [
            `Load ${data.loadReference} is booked at door ${data.doorCode}, ${data.facilityName}.`,
            `The gate accepts check-in until ${data.graceMinutes} minutes after the start time. ` +
                'If the truck cannot make it, cancel or reschedule now so the slot goes to ' +
                'another carrier.',
        ],
        details: [
            { label: 'Facility', value: data.facilityName },
            { label: 'Starts', value: startsAt },
            { label: 'Door', value: data.doorCode },
            { label: 'Load reference', value: data.loadReference },
        ],
        action: { label: 'Manage appointment', url: data.appointmentUrl },
    });
};
