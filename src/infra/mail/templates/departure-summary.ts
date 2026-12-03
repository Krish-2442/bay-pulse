import { formatDuration, formatFacilityDateTime, formatInr } from './format.js';
import { renderContent, type DetailRow, type RenderedEmail } from './layout.js';

export interface DepartureSummaryData {
    facilityName: string;
    timeZone: string;
    doorCode: string;
    loadReference: string;
    checkedInAt: string;
    departedAt: string;
    dwellMinutes: number;
    freeMinutes: number;
    palletCount: number;
    lumperPaise: number;
    detentionBlocks: number;
    detentionPaise: number;
    appointmentUrl: string;
}

export interface DepartureSummaryMessage {
    template: 'departure-summary';
    to: string;
    data: DepartureSummaryData;
}

// Same sign convention as the ledger: positive means the carrier owes, negative is a credit.
const describeNet = (netPaise: number): string => {
    if (netPaise > 0) {
        return `${formatInr(netPaise)} added to your balance`;
    }

    if (netPaise < 0) {
        return `${formatInr(-netPaise)} credited to you`;
    }

    return 'Nothing to pay for this visit';
};

const chargeRows = (data: DepartureSummaryData): DetailRow[] => {
    const rows: DetailRow[] = [];

    if (data.lumperPaise > 0) {
        const pallets = data.palletCount === 1 ? '1 pallet' : `${data.palletCount} pallets`;
        rows.push({
            label: 'Unloading (lumper)',
            value: `${formatInr(data.lumperPaise)} (${pallets})`,
        });
    }

    if (data.detentionPaise > 0) {
        const blocks = `${data.detentionBlocks} x 15 min`;
        rows.push({
            label: 'Detention credit',
            value: `-${formatInr(data.detentionPaise)} (${blocks})`,
        });
    }

    return rows;
};

export const renderDepartureSummary = (data: DepartureSummaryData): RenderedEmail => {
    const netPaise = data.lumperPaise - data.detentionPaise;

    return renderContent({
        subject: `Departure summary: ${data.loadReference} at ${data.facilityName}`,
        preheader: describeNet(netPaise),
        heading: `Load ${data.loadReference} has departed`,
        paragraphs: [
            `The truck left door ${data.doorCode} at ${data.facilityName}. ` +
                'Unloading charges and any detention credit below are already on your ledger.',
        ],
        details: [
            { label: 'Checked in', value: formatFacilityDateTime(data.checkedInAt, data.timeZone) },
            { label: 'Departed', value: formatFacilityDateTime(data.departedAt, data.timeZone) },
            { label: 'Time on site', value: formatDuration(data.dwellMinutes) },
            { label: 'Free time', value: formatDuration(data.freeMinutes) },
            ...chargeRows(data),
            { label: 'Net for this visit', value: describeNet(netPaise) },
        ],
        action: { label: 'View appointment', url: data.appointmentUrl },
    });
};
