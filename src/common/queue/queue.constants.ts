/** Central registry of queue names and repeatable job identifiers. */
export const QUEUE_NOTIFICATIONS = 'notifications';
export const JOB_SEND_NOTIFICATION = 'send-notification';

// Day 6: provisional holds lapse on their own so a forgotten hold cannot block
// a room indefinitely.
export const QUEUE_RESERVATIONS = 'reservations';
export const JOB_EXPIRE_HOLDS = 'expire-holds';

// Day 9: the night audit; charges slept nights, moving prepayments from
// deferred revenue into accommodation income.
export const QUEUE_LEDGER = 'ledger';
export const JOB_RECOGNISE_REVENUE = 'recognise-revenue';

// Day 10: closes unused payment links and releases card holds on lapsed bookings.
export const QUEUE_PAYMENTS = 'payments';
export const JOB_RELEASE_PAYMENTS = 'release-payments';

// Day 13: guest message automations (confirmation, pre-arrival, post-stay).
export const QUEUE_MESSAGING = 'messaging';
export const JOB_RUN_AUTOMATIONS = 'run-automations';

// Day 15: reads Airbnb, Booking.com and other channel calendars into reservations.
export const QUEUE_ICAL = 'ical';
export const JOB_SYNC_CALENDARS = 'sync-calendars';

// Day 16: POPIA retention purges.
export const QUEUE_RETENTION = 'retention';
export const JOB_PURGE_EXPIRED_PII = 'purge-expired-pii';
