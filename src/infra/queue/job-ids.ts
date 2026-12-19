// BullMQ rejects custom ids that contain ':' (its own key separator) or are made only of digits
// (its automatic ids), so every id we build starts with a word and joins its parts with '-'.
const JOB_ID_PATTERN = /^[A-Za-z][A-Za-z0-9-]*$/;

export const assertJobId = (jobId: string): string => {
    if (!JOB_ID_PATTERN.test(jobId)) {
        throw new Error(`Invalid job id "${jobId}": use letters, digits and '-' only`);
    }

    return jobId;
};

/**
 * The start time is part of the id: a reschedule produces a new id (and a new timer), while
 * re-adding the same booking's timer is ignored by BullMQ instead of creating a duplicate.
 */
export const reminderJobId = (appointmentId: string, startsAt: Date): string => {
    return assertJobId(`remind-${appointmentId}-${startsAt.getTime()}`);
};

export const noShowJobId = (appointmentId: string, startsAt: Date): string => {
    return assertJobId(`noshow-${appointmentId}-${startsAt.getTime()}`);
};

/** One detention alert per appointment: a truck checks in at most once. */
export const detentionJobId = (appointmentId: string): string => {
    return assertJobId(`detention-${appointmentId}`);
};

/** An email queued by a retried timer reuses its id, so a recipient never gets two copies. */
export const emailJobId = (source: string, recipientUserId: string): string => {
    return assertJobId(`mail-${source}-${recipientUserId}`);
};

export const noShowFeeEmailSource = (appointmentId: string): string => {
    return `noshowfee-${appointmentId}`;
};

/**
 * Event ids are globally unique UUIDv7s, so one id per issued pass: the booking hook and every
 * 202 re-queue for the same pass collapse into a single render.
 */
export const gatePassJobId = (eventId: string): string => {
    return assertJobId(`gatepass-${eventId}`);
};

/** One expiry timer per checkout; the capture removes it if it is still waiting. */
export const paymentExpiryJobId = (paymentId: string): string => {
    return assertJobId(`payexp-${paymentId}`);
};

/** A captured payment's receipt never changes, so one render job per payment. */
export const receiptJobId = (paymentId: string): string => {
    return assertJobId(`receipt-${paymentId}`);
};

/** Source for the receipt email ids: a webhook replay re-adds ids BullMQ already holds. */
export const paymentReceiptEmailSource = (paymentId: string): string => {
    return `receipt-${paymentId}`;
};

/** Scheduler-created ids look like "repeat:{scheduler}:{ms}", so colons are replaced. */
export const deadLetterJobId = (queueName: string, jobId: string): string => {
    return assertJobId(`dlq-${queueName}-${jobId.replaceAll(':', '-')}`);
};
