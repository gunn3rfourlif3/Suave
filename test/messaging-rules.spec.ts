import { createHmac } from 'node:crypto';
import {
  automationProblem, bareAddress, DEFAULT_TEMPLATES, guestDate, inboundPhone, localClock, parseInbound, parseWhatsAppWebhook,
  planChannels, PLACEHOLDERS, renderMessageEmail, renderTemplate, replyAddress, sendThrough, stayVars, stripQuoted,
  templateProblems, tokenFromAddresses, TRIGGERS, WHATSAPP_WINDOW_MS,
} from '@modules/messaging/messaging.rules';
import * as web from '../web/lib/messaging-shared';
import { Channel, ChannelProvider } from '@providers/notification/notification-provider.interface';
import { verifySignature } from '@common/webhooks/signature';

const stay = { status: 'confirmed', checkIn: '2026-12-10', checkOut: '2026-12-13', confirmedAt: null, marketingConsent: false };
const pre = { trigger: 'pre_arrival' as const, offsetDays: 3, sendHour: 10, purpose: 'service' as const };

describe('templates', () => {
  it('every default template is valid and uses only known placeholders', () => {
    for (const t of DEFAULT_TEMPLATES) expect(templateProblems({ ...t, channels: ['email'] })).toEqual([]);
  });

  it('names unknown placeholders and unclosed braces', () => {
    expect(templateProblems({ body: 'Hi {{guest_nme}}' })).toEqual(['Unknown placeholder: {{guest_nme}}.']);
    expect(templateProblems({ body: 'Hi {{guest_name}' })[0]).toMatch(/not closed/);
    expect(templateProblems({ body: 'Hi {{ guest_name }}' })).toEqual([]);
  });

  it('refuses days on a template that has no moment to count from', () => {
    expect(templateProblems({ trigger: 'manual', offsetDays: 2 })).toContain('A template sent by hand has no days before or after.');
    expect(templateProblems({ trigger: 'booking_confirmed', offsetDays: 1 })[0]).toMatch(/straight away/);
    expect(templateProblems({ trigger: 'pre_arrival', offsetDays: 61 })[0]).toMatch(/between 0 and 60/);
  });

  it('checks channels', () => {
    expect(templateProblems({ channels: [] })).toContain('Choose at least one channel.');
    expect(templateProblems({ channels: ['push'] })).toContain('Channels are email, WhatsApp and SMS.');
    expect(templateProblems({ channels: ['email', 'email'] })).toContain('Each channel once.');
  });

  it('fills placeholders and leaves nothing raw when a value is missing', () => {
    expect(renderTemplate('Dear {{guest_first_name}}, ref {{reference}}', { guest_first_name: 'Thandi' })).toBe('Dear Thandi, ref ');
  });

  it('builds stay variables a guest can read', () => {
    const v = stayVars({
      guestName: ' Thandi  Mokoena ', propertyName: 'Kloof House', reference: 'KH-7QX3M', checkIn: '2026-11-28',
      checkOut: '2026-12-01', checkInTime: '14:00:00', checkOutTime: '10:00:00', roomType: 'Garden Suite', adults: 2, children: 1,
    });
    expect(v).toMatchObject({
      guest_name: 'Thandi  Mokoena', guest_first_name: 'Thandi', nights: '3', check_in: 'Saturday 28 November 2026',
      check_in_time: '14:00', party: '2 adults and 1 child',
    });
    expect(stayVars({ guestName: 'X', preferredName: 'Tee', propertyName: 'P', reference: 'R', checkIn: '2026-01-01', checkOut: '2026-01-02', adults: 1, children: 0 }).guest_first_name).toBe('Tee');
    expect(guestDate('2028-02-29')).toBe('Tuesday 29 February 2028');
  });
});

describe('automationProblem', () => {
  it('pre-arrival waits for its day and hour, then runs until the day before arrival', () => {
    expect(automationProblem(pre, stay, '2026-12-06', 23)).toBe('not yet');
    expect(automationProblem(pre, stay, '2026-12-07', 9)).toBe('not yet');
    expect(automationProblem(pre, stay, '2026-12-07', 10)).toBeNull();
    expect(automationProblem(pre, stay, '2026-12-09', 20)).toBeNull();
    expect(automationProblem(pre, stay, '2026-12-10', 11)).toBe('too late');
  });

  it('an offset of 0 means the morning of arrival, and only that day', () => {
    const t = { ...pre, offsetDays: 0, sendHour: 8 };
    expect(automationProblem(t, stay, '2026-12-10', 8)).toBeNull();
    expect(automationProblem(t, stay, '2026-12-11', 8)).toBe('too late');
  });

  it('only confirmed stays get a pre-arrival', () => {
    for (const status of ['enquiry', 'hold', 'cancelled', 'no_show', 'checked_in']) {
      expect(automationProblem(pre, { ...stay, status }, '2026-12-08', 12)).not.toBeNull();
    }
  });

  it('post-stay goes from its day for two days, to departed guests only', () => {
    const t = { trigger: 'post_stay' as const, offsetDays: 1, sendHour: 11, purpose: 'service' as const };
    const s = { ...stay, status: 'checked_out' };
    expect(automationProblem(t, s, '2026-12-14', 10)).toBe('not yet');
    expect(automationProblem(t, s, '2026-12-14', 11)).toBeNull();
    expect(automationProblem(t, s, '2026-12-16', 23)).toBeNull();
    expect(automationProblem(t, s, '2026-12-17', 11)).toBe('too late');
    expect(automationProblem(t, { ...s, status: 'no_show' }, '2026-12-14', 12)).toBe('not departed');
  });

  it('a confirmation goes out soon after confirming and never late', () => {
    const t = { trigger: 'booking_confirmed' as const, offsetDays: 0, sendHour: 9, purpose: 'service' as const };
    const now = new Date('2026-11-25T08:00:00Z');
    expect(automationProblem(t, { ...stay, confirmedAt: '2026-11-25T07:55:00Z' }, '2026-11-25', 3, now)).toBeNull();
    expect(automationProblem(t, { ...stay, confirmedAt: '2026-11-22T07:55:00Z' }, '2026-11-25', 10, now)).toBe('confirmed too long ago');
    expect(automationProblem(t, { ...stay, status: 'hold', confirmedAt: null }, '2026-11-25', 10, now)).toBe('not confirmed');
  });

  it('marketing needs the guest’s consent; service messages do not', () => {
    expect(automationProblem({ ...pre, purpose: 'marketing' }, stay, '2026-12-08', 12)).toBe('no marketing consent');
    expect(automationProblem({ ...pre, purpose: 'marketing' }, { ...stay, marketingConsent: true }, '2026-12-08', 12)).toBeNull();
  });

  it('a template sent by hand never runs as an automation', () => {
    expect(automationProblem({ ...pre, trigger: 'manual', offsetDays: 0 }, stay, '2026-12-08', 12)).toBe('sent by hand');
  });

  it('reads the property’s own clock', () => {
    expect(localClock('Africa/Johannesburg', new Date('2026-11-25T22:30:00Z'))).toEqual({ date: '2026-11-26', hour: 0 });
    expect(localClock('Not/AZone', new Date('2026-11-25T10:00:00Z'))).toEqual({ date: '2026-11-25', hour: 12 });
  });
});

describe('channels', () => {
  const now = new Date('2026-11-25T12:00:00Z');
  it('keeps WhatsApp only inside the 24-hour window or with an approved template', () => {
    const contacts = { email: 'a@guest.test', phone: '+27821234567' };
    expect(planChannels(['whatsapp', 'email'], contacts, {}, now)).toEqual(['email']);
    expect(planChannels(['whatsapp', 'email'], contacts, { approvedTemplate: 'suave_message' }, now)).toEqual(['whatsapp', 'email']);
    const recent = new Date(now.getTime() - WHATSAPP_WINDOW_MS + 60_000);
    expect(planChannels(['whatsapp', 'sms'], contacts, { lastInboundAt: recent }, now)).toEqual(['whatsapp', 'sms']);
    const stale = new Date(now.getTime() - WHATSAPP_WINDOW_MS - 1);
    expect(planChannels(['whatsapp', 'sms'], contacts, { lastInboundAt: stale }, now)).toEqual(['sms']);
  });

  it('drops a channel the guest has no contact for', () => {
    expect(planChannels(['email', 'sms'], { email: null, phone: '+27821234567' }, {}, now)).toEqual(['sms']);
    expect(planChannels(['email', 'sms'], { email: null, phone: null }, {}, now)).toEqual([]);
  });

  it('cascades to the next channel and records every refusal', async () => {
    const p = (channel: Channel, ok: boolean, error?: string): ChannelProvider => ({ channel, send: async () => ({ ok, error, providerRef: ok ? `${channel}-1` : undefined }) });
    const providers = new Map<Channel, ChannelProvider>([['email', p('email', false, 'mailbox full')], ['sms', p('sms', true)]]);
    const out = await sendThrough(providers, ['whatsapp', 'email', 'sms'], { email: 'a@guest.test', phone: '+27821234567' }, (_c, to) => ({ to, subject: '', body: 'x' }));
    expect(out.channel).toBe('sms');
    expect(out.providerRef).toBe('sms-1');
    expect(out.attempts).toEqual([
      { channel: 'whatsapp', to: '+27821234567', ok: false, error: 'whatsapp is not configured' },
      { channel: 'email', to: 'a@guest.test', ok: false, error: 'mailbox full' },
      { channel: 'sms', to: '+27821234567', ok: true },
    ]);
  });

  it('counts a relay that rejected the recipient as a failure, and survives a throw', async () => {
    const providers = new Map<Channel, ChannelProvider>([
      ['email', { channel: 'email', send: async () => ({ ok: true, rejected: ['a@guest.test'] }) }],
      ['sms', { channel: 'sms', send: async () => { throw new Error('gateway down'); } }],
    ]);
    const out = await sendThrough(providers, ['email', 'sms'], { email: 'a@guest.test', phone: '+27821234567' }, (_c, to) => ({ to, subject: '', body: 'x' }));
    expect(out.channel).toBeNull();
    expect(out.attempts.map((a) => a.error)).toEqual(['refused', 'gateway down']);
  });
});

describe('replies', () => {
  it('routes an emailed reply by the token in its address', () => {
    const token = 'abcdefghij0123456789';
    const addr = replyAddress('guests@in.suave.test', token)!;
    expect(addr).toBe(`guests+${token}@in.suave.test`);
    expect(tokenFromAddresses(['someone@else.test', `Kloof House <${addr.toUpperCase()}>`])).toBe(token);
    expect(tokenFromAddresses(['guests+short@in.suave.test'])).toBeNull();
    expect(replyAddress(undefined, token)).toBeNull();
    expect(replyAddress('not an address', token)).toBeNull();
  });

  it('keeps only what the guest wrote', () => {
    const reply = 'Yes please, at 19:00.\n\nOn Tue, 25 Nov 2026 at 10:00, Kloof House <stay@kloofhouse.test> wrote:\n> Dear James\n> Would you like a table?';
    expect(stripQuoted(reply)).toBe('Yes please, at 19:00.');
    expect(stripQuoted('Thanks\n> quoted\nmore')).toBe('Thanks\nmore');
    expect(stripQuoted('> only quotes')).toBe('> only quotes');
  });

  it('parses Suave’s inbound shape', () => {
    const m = parseInbound('email', { from: 'James <WHITFIELD@guest.test>', to: ['guests+abcdefghij0123456789@in.suave.test'], subject: 'Re: hi', text: 'See you soon\n\nOn Mon wrote:\n> x', id: 'msg-1' });
    expect(m).toEqual({ channel: 'email', from: 'whitfield@guest.test', token: 'abcdefghij0123456789', subject: 'Re: hi', body: 'See you soon', providerRef: 'msg-1' });
    expect(parseInbound('sms', { from: '082 123 4567', text: 'hi' })!.from).toBe('+27821234567');
    expect(inboundPhone('447700900123')).toBe('+447700900123');
    expect(inboundPhone('0027821234567')).toBe('+27821234567');
    expect(parseInbound('sms', { from: '27821234567', text: ' hi ' })).toMatchObject({ from: '+27821234567', body: 'hi', token: null });
    expect(parseInbound('email', { from: 'a@b.test', text: '   ' })).toBeNull();
    expect(parseInbound('push', { from: 'a@b.test', text: 'x' })).toBeNull();
    expect(bareAddress(' A <X@Y.test> ')).toBe('x@y.test');
    expect(inboundPhone('+27 82 123 4567')).toBe('+27821234567');
  });

  it('parses a WhatsApp Cloud webhook, ignoring status callbacks', () => {
    const payload = { entry: [{ changes: [
      { value: { statuses: [{ id: 'wamid.s', status: 'read' }] } },
      { value: { messages: [
        { from: '27821234567', id: 'wamid.1', type: 'text', text: { body: 'Running late, there by 6' } },
        { from: '27821234567', id: 'wamid.2', type: 'image', image: { id: 'm' } },
      ] } },
    ] }] };
    expect(parseWhatsAppWebhook(payload)).toEqual([
      { channel: 'whatsapp', from: '+27821234567', token: null, subject: null, body: 'Running late, there by 6', providerRef: 'wamid.1' },
      { channel: 'whatsapp', from: '+27821234567', token: null, subject: null, body: '(The guest sent a photo; open WhatsApp to see it.)', providerRef: 'wamid.2' },
    ]);
    expect(parseWhatsAppWebhook({})).toEqual([]);
    expect(parseWhatsAppWebhook({ entry: 'nonsense' })).toEqual([]);
  });

  it('the inbound signature is HMAC-SHA256 of the raw body', () => {
    const raw = JSON.stringify({ from: 'a@b.test', text: 'x' });
    const sig = createHmac('sha256', 's3cret').update(raw).digest('hex');
    expect(verifySignature(raw, sig, 's3cret')).toBe(true);
    expect(verifySignature(raw + ' ', sig, 's3cret')).toBe(false);
    expect(verifySignature(raw, sig, '')).toBe(false);
  });
});

describe('the guest email', () => {
  it('escapes what people typed and falls back to Cypress for a bad colour', () => {
    const html = renderMessageEmail({ propertyName: 'Kloof <House>', brandColor: 'red;background:url(x)', body: 'Hi <b>there</b>\n\nSecond & last', footer: 'Reply "here"' });
    expect(html).toContain('Kloof &lt;House&gt;');
    expect(html).toContain('Hi &lt;b&gt;there&lt;/b&gt;');
    expect(html).toContain('Second &amp; last');
    expect(html).toContain('background:#1F2A24');
    expect(html).not.toMatch(/<script|url\(x\)|border-radius|box-shadow|gradient/);
    expect(renderMessageEmail({ propertyName: 'P', brandColor: '#2f6b4a', body: 'x' })).toContain('background:#2f6b4a');
  });
});

describe('the web copy', () => {
  it('lists the same triggers, channels and placeholders as the API', () => {
    expect(web.TRIGGERS).toEqual(TRIGGERS);
    expect(web.PLACEHOLDERS).toEqual(PLACEHOLDERS);
    expect(web.GUEST_CHANNELS).toEqual(['email', 'whatsapp', 'sms']);
    expect(Object.keys(web.TRIGGER_LABELS).sort()).toEqual([...TRIGGERS].sort());
  });
});
