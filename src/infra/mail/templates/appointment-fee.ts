import { formatFacilityDateTime, formatInr } from './format.js';
import { renderContent, type RenderedEmail } from './layout.js';

export type FeeType = 'NO_SHOW' | 'LATE_CANCEL';

export interface AppointmentFeeData {
    feeType: FeeType;
    facilityName: string;
    timeZone: string;
    startsAt: string;
    loadReference: string;
    amountPaise: number;
    balancesUrl: string;
}

export interface AppointmentFeeMessage {
    template: 'appointment-fee';
    to: string;
    data: AppointmentFeeData;
}

interface FeeWording {
    title: string;
    reason: string;
}

const feeWording = (data: AppointmentFeeData, startsAt: string): FeeWording => {
    switch (data.feeType) {
        case 'NO_SHOW':
            return {
                title: 'No-show fee',
                reason:
                    `The truck for load ${data.loadReference} did not check in within the grace ` +
                    `period of the ${startsAt} appointment, so the slot was released.`,
            };
        case 'LATE_CANCEL':
            return {
                title: 'Late cancellation fee',
                reason:
                    `The ${startsAt} appointment for load ${data.loadReference} was cancelled ` +
                    "inside the facility's late-cancellation window.",
            };
    }
};

export const renderAppointmentFee = (data: AppointmentFeeData): RenderedEmail => {
    const startsAt = formatFacilityDateTime(data.startsAt, data.timeZone);
    const amount = formatInr(data.amountPaise);
    const wording = feeWording(data, startsAt);

    return renderContent({
        subject: `${wording.title} of ${amount}: ${data.loadReference} at ${data.facilityName}`,
        preheader: `${amount} was added to your balance with ${data.facilityName}.`,
        heading: `${wording.title} of ${amount}`,
        paragraphs: [
            wording.reason,
            `${data.facilityName} charged ${amount}, which is now part of your balance with ` +
                'them. If the delay was caused on their side, ask the facility to waive it.',
        ],
        details: [
            { label: 'Facility', value: data.facilityName },
            { label: 'Appointment', value: startsAt },
            { label: 'Load reference', value: data.loadReference },
            { label: 'Fee', value: amount },
        ],
        action: { label: 'View balance', url: data.balancesUrl },
    });
};
