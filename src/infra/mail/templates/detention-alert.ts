import { addMinutes, formatDuration, formatFacilityTime, formatInr } from './format.js';
import { renderContent, type RenderedEmail } from './layout.js';

export interface DetentionAlertData {
    facilityName: string;
    timeZone: string;
    doorCode: string;
    carrierName: string;
    loadReference: string;
    clockStartedAt: string;
    freeMinutes: number;
    detentionBlockPaise: number;
    boardUrl: string;
}

export interface DetentionAlertMessage {
    template: 'detention-alert';
    to: string;
    data: DetentionAlertData;
}

export const renderDetentionAlert = (data: DetentionAlertData): RenderedEmail => {
    const freeTimeEndedAt = addMinutes(data.clockStartedAt, data.freeMinutes);
    const endedAt = formatFacilityTime(freeTimeEndedAt, data.timeZone);
    const blockRate = formatInr(data.detentionBlockPaise);

    return renderContent({
        subject: `Detention started: ${data.carrierName} at door ${data.doorCode}`,
        preheader: `Free time ended at ${endedAt}. Detention accrues at ${blockRate} per 15 minutes.`,
        heading: `Detention started at door ${data.doorCode}`,
        paragraphs: [
            `The free time of ${formatDuration(data.freeMinutes)} for load ` +
                `${data.loadReference} (${data.carrierName}) ended at ${endedAt}.`,
            `From now on, every completed 15-minute block until the truck departs is credited ` +
                `to the carrier at ${blockRate}. Moving the truck through the door quickly ` +
                'keeps the charge down.',
        ],
        details: [
            { label: 'Facility', value: data.facilityName },
            { label: 'Door', value: data.doorCode },
            { label: 'Carrier', value: data.carrierName },
            { label: 'Load reference', value: data.loadReference },
            { label: 'Free time ended', value: endedAt },
            { label: 'Rate per 15 minutes', value: blockRate },
        ],
        action: { label: 'Open live yard board', url: data.boardUrl },
    });
};
