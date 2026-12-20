const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const assertUuid = (value: string, field: string): void => {
    if (!UUID_PATTERN.test(value)) {
        throw new Error(`${field} must be a UUID, received "${value}"`);
    }
};

/**
 * Every stored PDF has one key derived from database ids, so no table has to remember where a
 * file lives and a retried job overwrites instead of duplicating. Receipts and statements follow
 * the same rule: receipts/{paymentId}.pdf, statements/{operatorId}/{carrierId}/{yyyy-mm}-{copy}.pdf.
 * The UUID check also keeps "../" and other path tricks out of the key.
 */
export const gatePassObjectKey = (appointmentId: string, eventId: string): string => {
    assertUuid(appointmentId, 'appointmentId');
    assertUuid(eventId, 'eventId');

    return `gate-passes/${appointmentId}/${eventId}.pdf`;
};

export const gatePassFilename = (appointmentId: string): string => {
    assertUuid(appointmentId, 'appointmentId');

    return `gate-pass-${appointmentId}.pdf`;
};

/** A capture is final, so one receipt per payment and no version in the key. */
export const receiptObjectKey = (paymentId: string): string => {
    assertUuid(paymentId, 'paymentId');

    return `receipts/${paymentId}.pdf`;
};

export const receiptFilename = (paymentId: string): string => {
    assertUuid(paymentId, 'paymentId');

    return `receipt-${paymentId}.pdf`;
};

const assertMonth = (month: string): void => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        throw new Error(`month must be YYYY-MM, received "${month}"`);
    }
};

/** Operator and carrier copies differ only in their "Copy for" line, so each has its own key. */
export const statementObjectKey = (
    operatorOrgId: string,
    carrierOrgId: string,
    month: string,
    recipient: 'OPERATOR' | 'CARRIER',
): string => {
    assertUuid(operatorOrgId, 'operatorOrgId');
    assertUuid(carrierOrgId, 'carrierOrgId');
    assertMonth(month);

    return `statements/${operatorOrgId}/${carrierOrgId}/${month}-${recipient.toLowerCase()}.pdf`;
};

export const statementFilename = (month: string): string => {
    assertMonth(month);

    return `statement-${month}.pdf`;
};
