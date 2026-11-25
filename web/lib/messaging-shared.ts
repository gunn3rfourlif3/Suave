/**
 * A hand copy of the vocabulary in src/modules/messaging/messaging.rules.ts
 * (web/ cannot import from src/). test/messaging-rules.spec.ts fails if they
 * drift. No imports, so the spec can load it without a browser.
 */
export const TRIGGERS = ['manual', 'booking_confirmed', 'pre_arrival', 'post_stay'] as const;
export type Trigger = (typeof TRIGGERS)[number];
export const TRIGGER_LABELS: Record<Trigger, string> = {
  manual: 'Sent by hand',
  booking_confirmed: 'When a booking is confirmed',
  pre_arrival: 'Before arrival',
  post_stay: 'After departure',
};

export const GUEST_CHANNELS = ['email', 'whatsapp', 'sms'] as const;
export type GuestChannel = (typeof GUEST_CHANNELS)[number];
export const CHANNEL_LABELS: Record<GuestChannel | 'note', string> = { email: 'Email', whatsapp: 'WhatsApp', sms: 'SMS', note: 'Note' };

export const PLACEHOLDERS = [
  'guest_name', 'guest_first_name', 'property_name', 'property_phone', 'property_email', 'reference',
  'check_in', 'check_out', 'check_in_time', 'check_out_time', 'nights', 'room_type', 'party',
] as const;

/** "3 days before arrival at 10:00", the way a manager says it. */
export function whenLabel(t: { trigger: Trigger; offsetDays: number; sendHour: number }): string {
  const hour = `${String(t.sendHour).padStart(2, '0')}:00`;
  const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
  switch (t.trigger) {
    case 'manual': return 'Sent by hand';
    case 'booking_confirmed': return 'As soon as a booking is confirmed';
    case 'pre_arrival': return t.offsetDays === 0 ? `On the morning of arrival, ${hour}` : `${days(t.offsetDays)} before arrival, ${hour}`;
    case 'post_stay': return t.offsetDays === 0 ? `On the day of departure, ${hour}` : `${days(t.offsetDays)} after departure, ${hour}`;
  }
}
