/**
 * Guest messaging rules, kept pure so they can be proved without a database:
 * what a template may say, how it is filled in, when an automation is due,
 * which channels a message may go out on, and how a reply finds its thread.
 *
 * The web app mirrors PLACEHOLDERS and TRIGGERS in web/lib/messaging.ts;
 * test/messaging-rules.spec.ts fails if the two drift.
 */
import type { Channel, ChannelProvider, DeliveryRequest } from '@providers/notification/notification-provider.interface';

export const TRIGGERS = ['manual', 'booking_confirmed', 'pre_arrival', 'post_stay'] as const;
export type Trigger = (typeof TRIGGERS)[number];

export const PURPOSES = ['service', 'marketing'] as const;
export type Purpose = (typeof PURPOSES)[number];

/** Channels a guest message may use. Push and in-app need an app the guest does not have in v1. */
export const GUEST_CHANNELS = ['email', 'whatsapp', 'sms'] as const;
export type GuestChannel = (typeof GUEST_CHANNELS)[number];

export const PLACEHOLDERS = [
  'guest_name', 'guest_first_name', 'property_name', 'property_phone', 'property_email', 'reference',
  'check_in', 'check_out', 'check_in_time', 'check_out_time', 'nights', 'room_type', 'party',
] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];
export type TemplateVars = Partial<Record<Placeholder, string>>;

const TOKEN = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** Problems with a template as written, in sentences for the person writing it. */
export function templateProblems(t: {
  name?: string; subject?: string | null; body?: string; trigger?: Trigger; offsetDays?: number; sendHour?: number;
  channels?: string[];
}): string[] {
  const out: string[] = [];
  if (t.name !== undefined && !t.name.trim()) out.push('Give the template a name.');
  if (t.body !== undefined && !t.body.trim()) out.push('The message is empty.');
  if (t.body !== undefined && t.body.length > 4000) out.push('Keep the message under 4 000 characters.');
  const unknown = new Set<string>();
  for (const text of [t.subject ?? '', t.body ?? '']) {
    for (const m of text.matchAll(TOKEN)) if (!(PLACEHOLDERS as readonly string[]).includes(m[1])) unknown.add(m[1]);
    // A lone brace pair that is not a placeholder is almost always a typo ({{guest_name} or {guest_name}}).
    const stripped = text.replace(TOKEN, '');
    if (/\{\{|\}\}/.test(stripped)) out.push('A placeholder is not closed: write it as {{guest_first_name}}.');
  }
  if (unknown.size) out.push(`Unknown placeholder${unknown.size > 1 ? 's' : ''}: ${[...unknown].map((u) => `{{${u}}}`).join(', ')}.`);
  if (t.offsetDays !== undefined && (!Number.isInteger(t.offsetDays) || t.offsetDays < 0 || t.offsetDays > 60)) {
    out.push('Days before or after must be between 0 and 60.');
  }
  if (t.trigger === 'manual' && t.offsetDays) out.push('A template sent by hand has no days before or after.');
  if (t.trigger === 'booking_confirmed' && t.offsetDays) out.push('A booking confirmation goes out straight away; it has no days before or after.');
  if (t.sendHour !== undefined && (!Number.isInteger(t.sendHour) || t.sendHour < 0 || t.sendHour > 23)) out.push('The hour to send must be between 0 and 23.');
  if (t.channels !== undefined) {
    if (!t.channels.length) out.push('Choose at least one channel.');
    if (t.channels.some((c) => !(GUEST_CHANNELS as readonly string[]).includes(c))) out.push('Channels are email, WhatsApp and SMS.');
    if (new Set(t.channels).size !== t.channels.length) out.push('Each channel once.');
  }
  return [...new Set(out)];
}

/** Fills placeholders. A value the booking does not have renders as nothing rather than as "{{…}}". */
export function renderTemplate(text: string, vars: TemplateVars): string {
  return text.replace(TOKEN, (_, key: string) => (vars as Record<string, string | undefined>)[key] ?? '');
}

export function firstName(name: string, preferred?: string | null): string {
  const p = (preferred ?? '').trim();
  if (p) return p;
  return name.trim().split(/\s+/)[0] ?? '';
}

const LONG = new Intl.DateTimeFormat('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** "Friday 28 November 2026": a guest reads a date, not an ISO string. */
export function guestDate(iso: string): string {
  return LONG.format(new Date(`${iso}T00:00:00Z`)).replace(',', '');
}

export function party(adults: number, children: number): string {
  const a = `${adults} adult${adults === 1 ? '' : 's'}`;
  return children ? `${a} and ${children} child${children === 1 ? '' : 'ren'}` : a;
}

export function stayVars(s: {
  guestName: string; preferredName?: string | null; propertyName: string; propertyPhone?: string | null;
  propertyEmail?: string | null; reference: string; checkIn: string; checkOut: string; checkInTime?: string | null;
  checkOutTime?: string | null; roomType?: string | null; adults: number; children: number;
}): TemplateVars {
  const nights = Math.round((Date.parse(s.checkOut) - Date.parse(s.checkIn)) / 86_400_000);
  return {
    guest_name: s.guestName.trim(),
    guest_first_name: firstName(s.guestName, s.preferredName),
    property_name: s.propertyName,
    property_phone: s.propertyPhone ?? '',
    property_email: s.propertyEmail ?? '',
    reference: s.reference,
    check_in: guestDate(s.checkIn),
    check_out: guestDate(s.checkOut),
    check_in_time: (s.checkInTime ?? '').slice(0, 5),
    check_out_time: (s.checkOutTime ?? '').slice(0, 5),
    nights: String(nights),
    room_type: s.roomType ?? '',
    party: party(s.adults, s.children),
  };
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** How long after its moment a post-stay message may still go out. Later than that it reads as an afterthought. */
export const POST_STAY_GRACE_DAYS = 2;
/** A confirmation that did not go out within this long (Redis down, say) is not sent late. */
export const CONFIRMATION_WINDOW_MS = 48 * 3_600_000;

export interface AutomationIn { trigger: Trigger; offsetDays: number; sendHour: number; purpose: Purpose }
export interface StayIn { status: string; checkIn: string; checkOut: string; confirmedAt: Date | string | null; marketingConsent: boolean }

/**
 * Whether an automation should go to this stay now. `localDate` and `localHour`
 * are the property's own clock. Returns null when it is due, else why not
 * (the reason is for tests and logs, never shown to a guest).
 *
 * Pre-arrival goes from its day and hour until the day before arrival (an
 * offset of 0 means the arrival day itself), so a late booking still gets its
 * directions but never a "see you in three days" on the day.
 */
export function automationProblem(t: AutomationIn, s: StayIn, localDate: string, localHour: number, now: Date = new Date()): string | null {
  if (t.trigger === 'manual') return 'sent by hand';
  if (t.purpose === 'marketing' && !s.marketingConsent) return 'no marketing consent';
  const reached = (day: string) => localDate > day || (localDate === day && localHour >= t.sendHour);
  switch (t.trigger) {
    case 'booking_confirmed': {
      if (!['confirmed', 'checked_in'].includes(s.status)) return 'not confirmed';
      if (!s.confirmedAt) return 'not confirmed';
      const at = new Date(s.confirmedAt).getTime();
      if (now.getTime() - at > CONFIRMATION_WINDOW_MS) return 'confirmed too long ago';
      if (localDate >= s.checkOut) return 'stay over';
      return null;
    }
    case 'pre_arrival': {
      if (s.status !== 'confirmed') return 'not a confirmed arrival';
      const day = addDays(s.checkIn, -t.offsetDays);
      if (!reached(day)) return 'not yet';
      if (t.offsetDays === 0 ? localDate > s.checkIn : localDate >= s.checkIn) return 'too late';
      return null;
    }
    case 'post_stay': {
      if (s.status !== 'checked_out') return 'not departed';
      const day = addDays(s.checkOut, t.offsetDays);
      if (!reached(day)) return 'not yet';
      if (localDate > addDays(day, POST_STAY_GRACE_DAYS)) return 'too late';
      return null;
    }
  }
  return 'unknown trigger';
}

/** The local date and hour of a moment in a timezone. */
export function localClock(timezone: string, now: Date = new Date()): { date: string; hour: number } {
  const fmt = (tz: string) => new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  let parts: Intl.DateTimeFormatPart[];
  try { parts = fmt(timezone); } catch { parts = fmt('Africa/Johannesburg'); }
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) % 24 };
}

/** WhatsApp lets a business write freely only within 24 hours of the guest's last message. */
export const WHATSAPP_WINDOW_MS = 24 * 3_600_000;

/**
 * The channels to try, in order, for one message. WhatsApp is kept only when
 * Meta would accept it: inside the guest's 24-hour window, or with an
 * approved template to open the conversation. A channel without a contact is
 * dropped here rather than failed later, so the record says what was tried.
 */
export function planChannels(
  order: readonly GuestChannel[],
  contacts: { email?: string | null; phone?: string | null },
  whatsapp: { lastInboundAt?: Date | string | null; approvedTemplate?: string | null },
  now: Date = new Date(),
): GuestChannel[] {
  const open = !!whatsapp.lastInboundAt && now.getTime() - new Date(whatsapp.lastInboundAt).getTime() < WHATSAPP_WINDOW_MS;
  return order.filter((c) => {
    if (c === 'email') return !!contacts.email;
    if (!contacts.phone) return false;
    if (c === 'whatsapp') return open || !!whatsapp.approvedTemplate;
    return true;
  });
}

export interface Attempt { channel: GuestChannel; to: string; ok: boolean; error?: string }

/**
 * The notification cascade, keeping every leg's answer: the first channel
 * that takes the message wins, and the ones that refused are recorded with
 * their reason so the inbox can say why an email became an SMS.
 */
export async function sendThrough(
  providers: Map<Channel, ChannelProvider> | undefined,
  order: GuestChannel[],
  contacts: { email?: string | null; phone?: string | null },
  build: (channel: GuestChannel, to: string) => DeliveryRequest,
): Promise<{ channel: GuestChannel | null; to: string | null; providerRef?: string; attempts: Attempt[] }> {
  const attempts: Attempt[] = [];
  for (const channel of order) {
    const to = channel === 'email' ? contacts.email : contacts.phone;
    if (!to) continue;
    const provider = providers?.get(channel);
    if (!provider) { attempts.push({ channel, to, ok: false, error: `${channel} is not configured` }); continue; }
    try {
      const r = await provider.send(build(channel, to));
      const ok = r.ok && !(r.rejected ?? []).length;
      attempts.push({ channel, to, ok, ...(ok ? {} : { error: r.error ?? 'refused' }) });
      if (ok) return { channel, to, providerRef: r.providerRef, attempts };
    } catch (e: any) {
      attempts.push({ channel, to, ok: false, error: String(e?.message ?? e) });
    }
  }
  return { channel: null, to: null, attempts };
}

/** An unguessable token that routes an emailed reply back to its thread. */
export const REPLY_TOKEN = /^[a-z0-9]{20}$/;

/**
 * `guests@in.example.com` + token → `guests+<token>@in.example.com`. With no
 * inbound address configured there is nowhere for replies to arrive, so the
 * property's own mailbox is the Reply-To instead.
 */
export function replyAddress(inbound: string | undefined | null, token: string): string | null {
  const m = /^([^@\s+]+)@([^@\s]+)$/.exec((inbound ?? '').trim());
  return m ? `${m[1]}+${token}@${m[2]}` : null;
}

/** Finds the reply token among the addresses an inbound email was sent to. */
export function tokenFromAddresses(addresses: string[]): string | null {
  for (const a of addresses) {
    const bare = (/<([^>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase();
    const m = /^[^@\s+]+\+([a-z0-9]{20})@/.exec(bare);
    if (m) return m[1];
  }
  return null;
}

/** Bare address out of "Name <a@b>". */
export function bareAddress(a: string): string {
  return (/<([^>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase();
}

/**
 * The quoted history a mail client appends to a reply would bury the guest's
 * new words, so the inbox keeps only what they wrote: everything above
 * "On … wrote:" or a line of "> " quotes.
 */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^On .{4,200}wrote:\s*$/.test(l) || (/^On /.test(l) && /wrote:\s*$/.test(lines[i + 1] ?? ''))) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(l) || /^_{5,}$/.test(l)) break;
    if (/^From: /.test(l) && out.length && /^\s*$/.test(out[out.length - 1])) break;
    if (/^>/.test(l)) continue;
    out.push(l);
  }
  const s = out.join('\n').trim();
  return s || text.trim();
}

export const preview = (body: string) => {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > 140 ? `${flat.slice(0, 139)}…` : flat;
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * One guest email: the property's name on a band of its brand colour, the
 * message in paragraphs, a quiet footer. Tables and inline styles for mail
 * clients; no images, webfonts or SVG. Everything a person typed is escaped.
 */
export function renderMessageEmail(m: { propertyName: string; brandColor?: string | null; body: string; footer?: string | null }): string {
  const color = /^#[0-9a-f]{6}$/i.test(m.brandColor ?? '') ? m.brandColor! : '#1F2A24';
  const paras = m.body.trim().split(/\n{2,}/).map((p) =>
    `<p style="margin:0 0 16px;font-family:Georgia,'Times New Roman',serif;font-size:16px;line-height:1.6;color:#1F2A24">${esc(p).replace(/\n/g, '<br>')}</p>`,
  ).join('');
  return `<!doctype html><html><body style="margin:0;padding:0;background:#F2EDE4">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F2EDE4"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#FBF8F3;border:1px solid #E3DACB">
<tr><td style="background:${color};padding:22px 32px;font-family:Georgia,'Times New Roman',serif;font-size:20px;letter-spacing:0.12em;text-transform:uppercase;color:#F2EDE4">${esc(m.propertyName)}</td></tr>
<tr><td style="padding:32px">${paras}</td></tr>
${m.footer ? `<tr><td style="padding:0 32px 28px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#5E625B">${esc(m.footer)}</td></tr>` : ''}
</table></td></tr></table></body></html>`;
}

/** The templates a property starts with. Written as the property would write them, not as a system would. */
export const DEFAULT_TEMPLATES: Array<{
  name: string; trigger: Trigger; offsetDays: number; sendHour: number; subject: string; body: string; active: boolean;
}> = [
  {
    name: 'Booking confirmed', trigger: 'booking_confirmed', offsetDays: 0, sendHour: 9, active: true,
    subject: 'Your stay at {{property_name}} is confirmed ({{reference}})',
    body: `Dear {{guest_first_name}},

Thank you for choosing {{property_name}}. Your stay is confirmed: {{nights}} nights from {{check_in}} to {{check_out}}, {{room_type}}, for {{party}}.

Your reference is {{reference}}. Should anything change, simply reply to this message.

Warm regards,
{{property_name}}`,
  },
  {
    name: 'Before you arrive', trigger: 'pre_arrival', offsetDays: 3, sendHour: 10, active: true,
    subject: 'Before you arrive at {{property_name}}',
    body: `Dear {{guest_first_name}},

We look forward to welcoming you on {{check_in}}. Check-in is from {{check_in_time}}.

If you would like a table booked, a transfer arranged, or there is an occasion we should know about, reply and we will see to it.

Until soon,
{{property_name}}
{{property_phone}}`,
  },
  {
    name: 'Thank you for staying', trigger: 'post_stay', offsetDays: 1, sendHour: 11, active: true,
    subject: 'Thank you from {{property_name}}',
    body: `Dear {{guest_first_name}},

Thank you for staying with us. We hope you left rested, and that we see you again.

If there is anything we could have done better, we would value hearing it: simply reply to this message.

With thanks,
{{property_name}}`,
  },
  {
    name: 'A note from the desk', trigger: 'manual', offsetDays: 0, sendHour: 9, active: true,
    subject: 'A note from {{property_name}}',
    body: `Dear {{guest_first_name}},



Kind regards,
{{property_name}}`,
  },
];

// ---- inbound ----

export interface InboundMessage { channel: GuestChannel; from: string; token: string | null; subject: string | null; body: string; providerRef: string | null }

const str = (v: unknown, max = 20000) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * A sender's number as E.164, to match the recipient Suave wrote to. Gateways
 * (Meta included) send international digits without the plus; a number that
 * starts with a single 0 is a South African local one.
 */
export function inboundPhone(raw: string): string {
  const s = raw.trim();
  const digits = s.replace(/\D/g, '');
  if (digits.length < 7) return s;
  if (s.startsWith('+')) return `+${digits}`;
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  if (digits.startsWith('0')) return `+27${digits.slice(1)}`;
  return `+${digits}`;
}

/**
 * Suave's own inbound shape, which a mail relay's parse webhook (or a small
 * adapter in front of an SMS gateway) posts to /webhooks/messages/:channel:
 * `{ from, to?: string[], subject?, text, id? }`. Returns null when it is not
 * a message a guest could have written.
 */
export function parseInbound(channel: string, payload: any): InboundMessage | null {
  if (channel !== 'email' && channel !== 'sms') return null;
  const fromRaw = str(payload?.from, 320).trim();
  const text = str(payload?.text);
  if (!fromRaw || !text.trim()) return null;
  const to: string[] = Array.isArray(payload?.to) ? payload.to.filter((x: unknown) => typeof x === 'string') : typeof payload?.to === 'string' ? [payload.to] : [];
  const body = channel === 'email' ? stripQuoted(text) : text.trim();
  return {
    channel,
    from: channel === 'email' ? bareAddress(fromRaw) : inboundPhone(fromRaw),
    token: channel === 'email' ? tokenFromAddresses(to) : null,
    subject: channel === 'email' ? str(payload?.subject, 200).trim() || null : null,
    body,
    providerRef: str(payload?.id, 200).trim() || null,
  };
}

/**
 * Messages out of a WhatsApp Cloud API webhook. Status callbacks (sent,
 * delivered, read) carry no `messages` and yield nothing. A photo or voice
 * note is recorded as a line saying so: the inbox stores text only.
 */
export function parseWhatsAppWebhook(payload: any): InboundMessage[] {
  const out: InboundMessage[] = [];
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      for (const m of Array.isArray(change?.value?.messages) ? change.value.messages : []) {
        const from = str(m?.from, 32);
        if (!from) continue;
        let body = '';
        if (m.type === 'text') body = str(m.text?.body);
        else if (m.type === 'button') body = str(m.button?.text);
        else if (m.type === 'interactive') body = str(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title);
        if (!body.trim()) body = `(The guest sent ${m.type === 'image' ? 'a photo' : m.type === 'audio' ? 'a voice note' : m.type === 'location' ? 'a location' : 'something other than text'}; open WhatsApp to see it.)`;
        out.push({ channel: 'whatsapp', from: inboundPhone(from), token: null, subject: null, body: body.trim(), providerRef: str(m.id, 200) || null });
      }
    }
  }
  return out;
}
