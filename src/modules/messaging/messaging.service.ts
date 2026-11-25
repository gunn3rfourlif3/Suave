import {
  BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, Optional,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes } from 'node:crypto';
import { DataSource } from 'typeorm';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { TenantRunner } from '@common/tenancy/tenant-runner.service';
import { rowsOf } from '@common/database/rows';
import type { Role } from '@modules/identity/membership.entity';
import { emailBrandForVendor } from '@common/email/email-brand';
import { CHANNEL_PROVIDERS, Channel, ChannelProvider, DeliveryRequest } from '@providers/notification/notification-provider.interface';
import {
  automationProblem, DEFAULT_TEMPLATES, GuestChannel, GUEST_CHANNELS, localClock, planChannels, preview, Purpose,
  renderMessageEmail, renderTemplate, replyAddress, sendThrough, stayVars, templateProblems, TemplateVars, Trigger,
} from './messaging.rules';
import {
  ConversationStatusDto, CreateTemplateDto, InboxQuery, NoteDto, SendMessageDto, StartConversationDto, UpdateTemplateDto,
} from './messaging.dto';

export const DESK: Role[] = ['vendor_owner', 'manager', 'front_desk'];
export const EDITORS: Role[] = ['vendor_owner', 'manager'];

const TEMPLATE_COLS = `t.id, t.property_id AS "propertyId", t.name, t.trigger, t.offset_days AS "offsetDays",
  t.send_hour AS "sendHour", t.purpose, t.subject, t.body, t.channels, t.whatsapp_template AS "whatsappTemplate",
  t.active, t.updated_at AS "updatedAt"`;
const MESSAGE_COLS = `m.id, m.conversation_id AS "conversationId", m.reservation_id AS "reservationId", m.direction,
  m.channel, m.status, m.template_id AS "templateId", tm.name AS "templateName", m.automation, m.recipient, m.subject,
  m.body, m.attempts, m.error, u.name AS "authorName", m.sent_at AS "sentAt", m.created_at AS "createdAt"`;
const MESSAGE_FROM = `messages m LEFT JOIN users u ON u.id = m.author_user_id LEFT JOIN message_templates tm ON tm.id = m.template_id`;

export interface TemplateRow {
  id: string; propertyId: string; name: string; trigger: Trigger; offsetDays: number; sendHour: number; purpose: Purpose;
  subject: string; body: string; channels: GuestChannel[]; whatsappTemplate: string | null; active: boolean;
}
export interface ConversationRow {
  id: string; propertyId: string; guestId: string; status: string; replyToken: string; lastInboundAt: string | null;
  propertyName: string; propertyEmail: string | null; propertyPhone: string | null; timezone: string;
  guestName: string; preferredName: string | null; guestEmail: string | null; guestPhone: string | null;
  vip: boolean; marketingConsent: boolean;
}
export interface StayRow {
  id: string; propertyId: string; guestId: string | null; reference: string; status: string; checkIn: string; checkOut: string;
  adults: number; children: number; guestName: string; guestEmail: string | null; guestPhone: string | null;
  confirmedAt: string | null; roomType: string | null;
}

const blank = (s?: string | null) => {
  const t = (s ?? '').trim();
  return t ? t : null;
};
const newToken = () => {
  // 20 characters of [a-z0-9]: ~103 bits, sliced from base32 of random bytes.
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(20);
  return Array.from(bytes, (b) => alphabet[b % 36]).join('');
};

/**
 * Guest messaging. One conversation per guest per property holds everything
 * said either way and the desk's internal notes. Messages go out through the
 * notification cascade (email, WhatsApp, SMS in the template's order), and
 * every leg's answer is kept on the message, so "not delivered" always says
 * why. Automations (confirmation, pre-arrival, post-stay) are sent by
 * MessageAutomationProcessor through runAutomation(); the database makes
 * each go to a stay at most once.
 */
@Injectable()
export class MessagingService {
  private readonly log = new Logger('Messaging');

  constructor(
    private readonly tenant: TenantContextService,
    private readonly runner: TenantRunner,
    @InjectDataSource() private readonly ds: DataSource,
    @Optional() @Inject(CHANNEL_PROVIDERS) private readonly channels?: Map<Channel, ChannelProvider>,
  ) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  // ---- templates ----

  /** A property's templates; a property with none is given the defaults first, so automations work from day one. */
  async templates(propertyId: string) {
    await this.property(propertyId);
    await this.ensureDefaults(propertyId);
    return this.q<TemplateRow>(
      `SELECT ${TEMPLATE_COLS} FROM message_templates t WHERE t.property_id = $1
        ORDER BY CASE t.trigger WHEN 'booking_confirmed' THEN 0 WHEN 'pre_arrival' THEN 1 WHEN 'post_stay' THEN 2 ELSE 3 END,
                 t.offset_days DESC, lower(t.name)`,
      [propertyId],
    );
  }

  async ensureDefaults(propertyId: string): Promise<number> {
    const [{ n }] = await this.q<{ n: number }>(`SELECT count(*)::int AS n FROM message_templates WHERE property_id = $1`, [propertyId]);
    if (n > 0) return 0;
    for (const t of DEFAULT_TEMPLATES) {
      await this.q(
        `INSERT INTO message_templates (vendor_id, property_id, name, trigger, offset_days, send_hour, subject, body, active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
        [this.vendor(), propertyId, t.name, t.trigger, t.offsetDays, t.sendHour, t.subject, t.body, t.active, this.userId()],
      );
    }
    return DEFAULT_TEMPLATES.length;
  }

  async createTemplate(dto: CreateTemplateDto) {
    await this.property(dto.propertyId);
    const t = {
      name: dto.name.trim(), trigger: dto.trigger, offsetDays: dto.offsetDays ?? 0, sendHour: dto.sendHour ?? 9,
      purpose: dto.purpose ?? 'service', subject: dto.subject?.trim() ?? '', body: dto.body, channels: dto.channels ?? ['email'],
    };
    this.check(templateProblems(t));
    const [row] = await this.unique(() => this.q<{ id: string }>(
      `INSERT INTO message_templates (vendor_id, property_id, name, trigger, offset_days, send_hour, purpose, subject, body, channels,
                                      whatsapp_template, active, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [this.vendor(), dto.propertyId, t.name, t.trigger, t.offsetDays, t.sendHour, t.purpose, t.subject, t.body, t.channels,
        blank(dto.whatsappTemplate), dto.active ?? true, this.userId()],
    ));
    return this.template(row.id);
  }

  async updateTemplate(id: string, dto: UpdateTemplateDto) {
    const cur = await this.template(id);
    const next = {
      name: dto.name?.trim() ?? cur.name, trigger: dto.trigger ?? cur.trigger,
      // Switching to a trigger without days clears the days rather than refusing the change.
      offsetDays: dto.offsetDays ?? (dto.trigger && !['pre_arrival', 'post_stay'].includes(dto.trigger) ? 0 : cur.offsetDays),
      sendHour: dto.sendHour ?? cur.sendHour, purpose: dto.purpose ?? cur.purpose, subject: dto.subject?.trim() ?? cur.subject,
      body: dto.body ?? cur.body, channels: dto.channels ?? cur.channels,
      whatsappTemplate: dto.whatsappTemplate === undefined ? cur.whatsappTemplate : blank(dto.whatsappTemplate),
      active: dto.active ?? cur.active,
    };
    this.check(templateProblems(next));
    await this.unique(() => this.q(
      `UPDATE message_templates SET name = $2, trigger = $3, offset_days = $4, send_hour = $5, purpose = $6, subject = $7, body = $8,
              channels = $9, whatsapp_template = $10, active = $11, updated_at = now() WHERE id = $1`,
      [id, next.name, next.trigger, next.offsetDays, next.sendHour, next.purpose, next.subject, next.body, next.channels,
        next.whatsappTemplate, next.active],
    ));
    return this.template(id);
  }

  async template(id: string): Promise<TemplateRow> {
    const [row] = await this.q<TemplateRow>(`SELECT ${TEMPLATE_COLS} FROM message_templates t WHERE t.id = $1`, [id]);
    if (!row) throw new NotFoundException('Template not found');
    return row;
  }

  /** The template as a guest would read it, filled from a booking or from a made-up stay. */
  async previewTemplate(id: string, reservationId?: string) {
    const t = await this.template(id);
    let vars: TemplateVars;
    if (reservationId) {
      const stay = await this.stay(reservationId);
      if (stay.propertyId !== t.propertyId) throw new BadRequestException('That booking is at another property.');
      vars = await this.varsFor(stay);
    } else {
      const p = await this.property(t.propertyId);
      const inTwoWeeks = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
      const out = new Date(Date.now() + 17 * 86_400_000).toISOString().slice(0, 10);
      vars = stayVars({
        guestName: 'Thandi Mokoena', propertyName: p.name, propertyPhone: p.phone, propertyEmail: p.email, reference: 'KH-7QX3M',
        checkIn: inTwoWeeks, checkOut: out, checkInTime: p.checkInTime, checkOutTime: p.checkOutTime, roomType: 'Garden Suite',
        adults: 2, children: 0,
      });
    }
    const brand = await emailBrandForVendor(this.tenant.getManager(), this.tenant.vendorId);
    const p = await this.property(t.propertyId);
    const body = renderTemplate(t.body, vars);
    return {
      subject: renderTemplate(t.subject, vars), body,
      html: renderMessageEmail({ propertyName: p.name, brandColor: brand.brandColor, body, footer: this.footer(p.name) }),
    };
  }

  // ---- the inbox ----

  async inbox(dto: InboxQuery) {
    const show = dto.show ?? 'open';
    const params: unknown[] = [dto.propertyId];
    let where = `c.property_id = $1`;
    if (show === 'open' || show === 'closed') where += ` AND c.status = '${show}'`;
    if (show === 'unread') where += ` AND c.last_inbound_at IS NOT NULL AND (c.staff_read_at IS NULL OR c.last_inbound_at > c.staff_read_at)`;
    const term = dto.q?.trim();
    if (term) {
      params.push(`%${term.toLowerCase()}%`);
      const digits = term.replace(/\D/g, '');
      params.push(digits.length >= 4 ? `%${digits}%` : null);
      where += ` AND (lower(g.name) LIKE $2 OR lower(coalesce(g.email, '')) LIKE $2
                   OR ($3::text IS NOT NULL AND regexp_replace(coalesce(g.phone, ''), '\\D', '', 'g') LIKE $3))`;
    }
    return this.q(
      `SELECT c.id, c.guest_id AS "guestId", g.name AS "guestName", g.vip, c.status, c.last_message_at AS "lastMessageAt",
              c.last_message_preview AS "lastMessagePreview", c.last_inbound_at AS "lastInboundAt",
              (c.last_inbound_at IS NOT NULL AND (c.staff_read_at IS NULL OR c.last_inbound_at > c.staff_read_at)) AS unread,
              (SELECT count(*)::int FROM messages m WHERE m.conversation_id = c.id AND m.status = 'failed') AS failed,
              nx.reference AS "nextReference", to_char(nx.check_in, 'YYYY-MM-DD') AS "nextCheckIn", nx.status AS "nextStatus"
         FROM conversations c
         JOIN guests g ON g.id = c.guest_id
         LEFT JOIN LATERAL (
           SELECT r.reference, r.check_in, r.status FROM reservations r
            WHERE r.guest_id = c.guest_id AND r.property_id = c.property_id AND r.status IN ('enquiry','hold','confirmed','checked_in')
            ORDER BY r.check_in LIMIT 1) nx ON true
        WHERE ${where}
        ORDER BY c.last_message_at DESC NULLS LAST, c.created_at DESC
        LIMIT 200`,
      params,
    );
  }

  /** Unread threads per property, for the nav's dot. */
  async unreadCount(propertyId: string) {
    const [{ n }] = await this.q<{ n: number }>(
      `SELECT count(*)::int AS n FROM conversations c WHERE c.property_id = $1 AND c.last_inbound_at IS NOT NULL
          AND (c.staff_read_at IS NULL OR c.last_inbound_at > c.staff_read_at)`,
      [propertyId],
    );
    return { unread: n };
  }

  async conversation(id: string) {
    const c = await this.conversationRow(id);
    const messages = await this.q(`SELECT ${MESSAGE_COLS} FROM ${MESSAGE_FROM} WHERE m.conversation_id = $1 ORDER BY m.created_at, m.id`, [id]);
    const stays = await this.q(
      `SELECT r.id, r.reference, r.status, to_char(r.check_in, 'YYYY-MM-DD') AS "checkIn", to_char(r.check_out, 'YYYY-MM-DD') AS "checkOut",
              rm.name AS "roomName"
         FROM reservations r JOIN rooms rm ON rm.id = r.room_id
        WHERE r.guest_id = $1 AND r.property_id = $2 ORDER BY r.check_in DESC LIMIT 20`,
      [c.guestId, c.propertyId],
    );
    const windowOpen = !!c.lastInboundAt && Date.now() - new Date(c.lastInboundAt).getTime() < 24 * 3_600_000;
    return {
      id: c.id, status: c.status, propertyId: c.propertyId,
      guest: { id: c.guestId, name: c.guestName, email: c.guestEmail, phone: c.guestPhone, vip: c.vip },
      whatsappWindowOpen: windowOpen,
      channelsConfigured: GUEST_CHANNELS.filter((ch) => this.channels?.has(ch)),
      messages, stays,
    };
  }

  async markRead(id: string) {
    await this.conversationRow(id);
    await this.q(`UPDATE conversations SET staff_read_at = now() WHERE id = $1`, [id]);
    return { read: true };
  }

  async setStatus(id: string, dto: ConversationStatusDto) {
    await this.conversationRow(id);
    await this.q(`UPDATE conversations SET status = $2, updated_at = now() WHERE id = $1`, [id, dto.status]);
    return { id, status: dto.status };
  }

  /** Finds or opens the thread with a guest (or a booking's guest) at a property. */
  async start(dto: StartConversationDto) {
    let guestId = dto.guestId ?? null;
    let propertyId = dto.propertyId ?? null;
    if (dto.reservationId) {
      const stay = await this.stay(dto.reservationId);
      if (!stay.guestId) throw new BadRequestException('This booking has no guest profile to write to.');
      if (guestId && guestId !== stay.guestId) throw new BadRequestException('That guest is not on this booking.');
      guestId = stay.guestId;
      propertyId = stay.propertyId;
    }
    if (!guestId || !propertyId) throw new BadRequestException('Say which guest (and property), or which booking.');
    const [g] = await this.q(`SELECT id FROM guests WHERE id = $1`, [guestId]);
    if (!g) throw new NotFoundException('Guest not found');
    await this.property(propertyId);
    const id = await this.conversationFor(propertyId, guestId);
    return this.conversation(id);
  }

  async conversationFor(propertyId: string, guestId: string): Promise<string> {
    const [found] = await this.q<{ id: string }>(`SELECT id FROM conversations WHERE property_id = $1 AND guest_id = $2`, [propertyId, guestId]);
    if (found) return found.id;
    const [row] = await this.q<{ id: string }>(
      `INSERT INTO conversations (vendor_id, property_id, guest_id, reply_token) VALUES ($1, $2, $3, $4)
       ON CONFLICT (property_id, guest_id) DO UPDATE SET updated_at = conversations.updated_at RETURNING id`,
      [this.vendor(), propertyId, guestId, newToken()],
    );
    return row.id;
  }

  async reservationMessages(reservationId: string) {
    const stay = await this.stay(reservationId);
    const conv = stay.guestId
      ? (await this.q<{ id: string }>(`SELECT id FROM conversations WHERE property_id = $1 AND guest_id = $2`, [stay.propertyId, stay.guestId]))[0]
      : undefined;
    const messages = await this.q(
      `SELECT ${MESSAGE_COLS} FROM ${MESSAGE_FROM} WHERE m.reservation_id = $1 ORDER BY m.created_at DESC LIMIT 50`, [reservationId],
    );
    return { conversationId: conv?.id ?? null, messages };
  }

  // ---- sending ----

  async send(conversationId: string, dto: SendMessageDto) {
    const c = await this.conversationRow(conversationId);
    if (!dto.body.trim()) throw new BadRequestException('The message is empty.');
    const stay = await this.stayFor(c, dto.reservationId);
    const vars = stay ? await this.varsFor(stay) : this.guestOnlyVars(c);
    let template: TemplateRow | null = null;
    if (dto.templateId) {
      template = await this.template(dto.templateId);
      if (template.propertyId !== c.propertyId) throw new BadRequestException('That template belongs to another property.');
      if (template.purpose === 'marketing' && !c.marketingConsent) {
        throw new BadRequestException(`${c.guestName} has not agreed to marketing messages. Record their consent on the guest profile first.`);
      }
    }
    const unknown = templateProblems({ subject: dto.subject ?? '', body: dto.body }).filter((p) => /placeholder/i.test(p));
    this.check(unknown);
    const body = renderTemplate(dto.body, vars).trim();
    const subject = renderTemplate(dto.subject?.trim() || template?.subject || `A message from ${c.propertyName}`, vars);
    const order: GuestChannel[] = !dto.channel || dto.channel === 'auto'
      ? (template?.channels.length ? [...template.channels, ...GUEST_CHANNELS.filter((x) => !template!.channels.includes(x))] : this.defaultOrder())
      : [dto.channel];
    const msg = await this.deliver(c, {
      reservationId: stay?.id ?? null, templateId: template?.id ?? null, automation: false, subject, body, order,
      whatsappTemplate: template?.whatsappTemplate ?? null, firstName: vars.guest_first_name ?? '',
    });
    // A channel chosen by hand that fails is reported, not swapped for another.
    return msg;
  }

  async note(conversationId: string, dto: NoteDto) {
    const c = await this.conversationRow(conversationId);
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('The note is empty.');
    if (dto.reservationId) await this.stayOfGuest(c, dto.reservationId);
    const [row] = await this.q<{ id: string }>(
      `INSERT INTO messages (vendor_id, conversation_id, reservation_id, direction, channel, status, body, author_user_id)
       VALUES ($1, $2, $3, 'note', 'note', 'noted', $4, $5) RETURNING id`,
      [this.vendor(), c.id, dto.reservationId ?? null, body, this.userId()],
    );
    return this.message(row.id);
  }

  /**
   * One automation to one stay, inside that vendor's context. The message row
   * is written first: uq_messages_automation makes a second worker wait here
   * and then find it already claimed, before anything reaches the guest.
   */
  async runAutomation(reservationId: string, templateId: string, now = new Date()): Promise<'sent' | 'failed' | 'skipped'> {
    const t = await this.template(templateId);
    const stay = await this.stay(reservationId);
    if (!t.active || !stay.guestId || stay.propertyId !== t.propertyId) return 'skipped';
    const property = await this.property(t.propertyId);
    const [g] = await this.q<{ marketingConsent: boolean }>(
      `SELECT marketing_consent AS "marketingConsent" FROM guests WHERE id = $1`, [stay.guestId],
    );
    const clock = localClock(property.timezone, now);
    const why = automationProblem(
      { trigger: t.trigger, offsetDays: t.offsetDays, sendHour: t.sendHour, purpose: t.purpose },
      { status: stay.status, checkIn: stay.checkIn, checkOut: stay.checkOut, confirmedAt: stay.confirmedAt, marketingConsent: !!g?.marketingConsent },
      clock.date, clock.hour, now,
    );
    if (why) return 'skipped';
    const convId = await this.conversationFor(stay.propertyId, stay.guestId);
    const c = await this.conversationRow(convId);
    const vars = await this.varsFor(stay);
    const order = [...t.channels];
    try {
      const msg = await this.deliver(c, {
        reservationId: stay.id, templateId: t.id, automation: true, subject: renderTemplate(t.subject, vars),
        body: renderTemplate(t.body, vars).trim(), order, whatsappTemplate: t.whatsappTemplate, firstName: vars.guest_first_name ?? '',
      });
      return msg.status === 'sent' ? 'sent' : 'failed';
    } catch (e: any) {
      if (e?.code === '23505') return 'skipped';
      throw e;
    }
  }

  /**
   * Records the message, tries the cascade, records the outcome. The words
   * are fixed when the row is written; only the delivery columns change.
   */
  private async deliver(c: ConversationRow, m: {
    reservationId: string | null; templateId: string | null; automation: boolean; subject: string; body: string;
    order: GuestChannel[]; whatsappTemplate: string | null; firstName: string;
  }) {
    const contacts = await this.contactsFor(c, m.reservationId);
    const plan = planChannels(m.order, contacts, { lastInboundAt: c.lastInboundAt, approvedTemplate: m.whatsappTemplate });
    // Claim the row first (an automation's uniqueness lives on it), in a
    // savepoint so a duplicate does not poison the job's transaction.
    const manager = this.tenant.getManager();
    await manager.query(`SAVEPOINT message_claim`);
    let id: string;
    try {
      const [row] = rowsOf<{ id: string }>(await manager.query(
        `INSERT INTO messages (vendor_id, conversation_id, reservation_id, direction, status, template_id, automation, subject, body, author_user_id)
         VALUES ($1, $2, $3, 'out', 'sending', $4, $5, $6, $7, $8) RETURNING id`,
        [this.vendor(), c.id, m.reservationId, m.templateId, m.automation, m.subject || null, m.body, m.automation ? null : this.userId()],
      ));
      id = row.id;
      await manager.query(`RELEASE SAVEPOINT message_claim`);
    } catch (e) {
      await manager.query(`ROLLBACK TO SAVEPOINT message_claim`);
      throw e;
    }

    let result: Awaited<ReturnType<typeof sendThrough>>;
    if (!plan.length) {
      const why = !contacts.email && !contacts.phone
        ? 'There is no email address or phone number for this guest.'
        : m.order.length === 1 && m.order[0] === 'whatsapp'
          ? 'WhatsApp can only be used within 24 hours of the guest writing, or with an approved WhatsApp template.'
          : 'None of the chosen channels has a contact for this guest.';
      result = { channel: null, to: null, attempts: [] };
      await this.q(`UPDATE messages SET status = 'failed', error = $2 WHERE id = $1`, [id, why]);
    } else {
      const brand = await emailBrandForVendor(this.tenant.getManager(), this.tenant.vendorId);
      const replyTo = replyAddress(process.env.INBOUND_EMAIL_ADDRESS, c.replyToken) ?? c.propertyEmail;
      const fromEmail = process.env.SMTP_FROM && !process.env.SMTP_FROM.includes('<') ? process.env.SMTP_FROM : null;
      const html = renderMessageEmail({ propertyName: c.propertyName, brandColor: brand.brandColor, body: m.body, footer: this.footer(c.propertyName) });
      const windowOpen = !!c.lastInboundAt && Date.now() - new Date(c.lastInboundAt).getTime() < 24 * 3_600_000;
      result = await sendThrough(this.channels, plan, contacts, (channel, to): DeliveryRequest => {
        if (channel === 'email') {
          return {
            to, subject: m.subject || `A message from ${c.propertyName}`, body: m.body, html,
            ...(replyTo ? { replyTo: { email: replyTo, name: c.propertyName } } : {}),
            ...(fromEmail ? { from: { email: fromEmail, name: c.propertyName } } : {}),
          };
        }
        // WhatsApp outside the window must open with the approved template:
        // {{1}} first name, {{2}} property, {{3}} the message (see CLAUDE.md).
        const template = channel === 'whatsapp' && !windowOpen && m.whatsappTemplate
          ? { name: m.whatsappTemplate, vars: [m.firstName || 'there', c.propertyName, m.body.replace(/\s*\n\s*/g, ' ')], kind: 'utility' as const }
          : undefined;
        return { to, subject: '', body: m.body, ...(template ? { template } : {}) };
      });
      const failed = !result.channel;
      await this.q(
        `UPDATE messages SET status = $2, channel = $3, recipient = $4, attempts = $5::jsonb, error = $6, provider_ref = $7,
                sent_at = CASE WHEN $2 = 'sent' THEN now() END WHERE id = $1`,
        [id, failed ? 'failed' : 'sent', result.channel, result.to, JSON.stringify(result.attempts),
          failed ? result.attempts.map((a) => `${a.channel}: ${a.error}`).join('; ') || 'nothing could deliver it' : null,
          result.providerRef ?? null],
      );
      if (failed) this.log.warn(`message ${id} to guest ${c.guestId} not delivered`);
    }
    await this.touch(c.id, m.body, false);
    return this.message(id);
  }

  // ---- inbound ----

  /**
   * A reply from a guest, from a webhook with no tenant: routed by the reply
   * token in the address (email), else by who we last wrote to at that
   * address or number. Unroutable messages are dropped with a log line,
   * never guessed into a thread.
   */
  async receive(m: { channel: GuestChannel; from: string; token?: string | null; subject?: string | null; body: string; providerRef?: string | null }) {
    let target: { vendorId: string; conversationId: string } | undefined;
    if (m.token) [target] = await this.ds.query(`SELECT * FROM conversation_by_token($1)`, [m.token]);
    if (!target && m.from) [target] = await this.ds.query(`SELECT * FROM conversation_for_recipient($1)`, [m.from]);
    if (!target) {
      this.log.warn(`inbound ${m.channel} from ${m.channel === 'email' ? m.from.replace(/^[^@]+/, '***') : '***' + m.from.slice(-4)} matched no conversation`);
      return { routed: false as const };
    }
    return this.runner.runInVendorContext(target.vendorId, async () => {
      const [row] = await this.q<{ id: string }>(
        `INSERT INTO messages (vendor_id, conversation_id, reservation_id, direction, channel, status, recipient, subject, body, provider_ref)
         SELECT $1, c.id,
                (SELECT r.id FROM reservations r WHERE r.guest_id = c.guest_id AND r.property_id = c.property_id
                   AND r.status IN ('confirmed','checked_in','hold','enquiry','checked_out')
                 ORDER BY abs(r.check_in - current_date), r.check_in DESC LIMIT 1),
                'in', $3, 'received', $4, $5, $6, $7
           FROM conversations c WHERE c.id = $2
         ON CONFLICT (channel, provider_ref) WHERE direction = 'in' AND provider_ref IS NOT NULL DO NOTHING
         RETURNING id`,
        [target!.vendorId, target!.conversationId, m.channel, m.from, blank(m.subject), m.body.slice(0, 20000), blank(m.providerRef)],
      );
      if (!row) return { routed: true as const, duplicate: true };
      await this.touch(target!.conversationId, m.body, true);
      return { routed: true as const, duplicate: false, messageId: row.id };
    });
  }

  // ---- internals ----

  private async touch(conversationId: string, body: string, inbound: boolean) {
    await this.q(
      `UPDATE conversations SET last_message_at = now(), last_message_preview = $2, updated_at = now()
              ${inbound ? `, last_inbound_at = now(), status = 'open'` : ''}
        WHERE id = $1`,
      [conversationId, preview(body)],
    );
  }

  private async message(id: string) {
    const [row] = await this.q(`SELECT ${MESSAGE_COLS} FROM ${MESSAGE_FROM} WHERE m.id = $1`, [id]);
    return row;
  }

  private async conversationRow(id: string): Promise<ConversationRow> {
    const [c] = await this.q<ConversationRow>(
      `SELECT c.id, c.property_id AS "propertyId", c.guest_id AS "guestId", c.status, c.reply_token AS "replyToken",
              c.last_inbound_at AS "lastInboundAt", p.name AS "propertyName", p.email AS "propertyEmail", p.phone AS "propertyPhone",
              p.timezone, g.name AS "guestName", g.preferred_name AS "preferredName", g.email AS "guestEmail", g.phone AS "guestPhone",
              g.vip, g.marketing_consent AS "marketingConsent"
         FROM conversations c JOIN properties p ON p.id = c.property_id JOIN guests g ON g.id = c.guest_id
        WHERE c.id = $1`,
      [id],
    );
    if (!c) throw new NotFoundException('Conversation not found');
    return c;
  }

  private async stay(id: string): Promise<StayRow> {
    const [s] = await this.q<StayRow>(
      `SELECT r.id, r.property_id AS "propertyId", r.guest_id AS "guestId", r.reference, r.status,
              to_char(r.check_in, 'YYYY-MM-DD') AS "checkIn", to_char(r.check_out, 'YYYY-MM-DD') AS "checkOut",
              r.adults, r.children, r.guest_name AS "guestName", NULLIF(r.guest_email, '') AS "guestEmail",
              NULLIF(r.guest_phone, '') AS "guestPhone", r.confirmed_at AS "confirmedAt", rt.name AS "roomType"
         FROM reservations r LEFT JOIN room_types rt ON rt.id = r.room_type_id WHERE r.id = $1`,
      [id],
    );
    if (!s) throw new NotFoundException('Reservation not found');
    return s;
  }

  private async stayOfGuest(c: ConversationRow, reservationId: string): Promise<StayRow> {
    const s = await this.stay(reservationId);
    if (s.guestId !== c.guestId || s.propertyId !== c.propertyId) throw new BadRequestException('That booking is not this guest’s.');
    return s;
  }

  /** The stay a message is about: the one named, else the guest's current, next or most recent stay here. */
  private async stayFor(c: ConversationRow, reservationId?: string): Promise<StayRow | null> {
    if (reservationId) return this.stayOfGuest(c, reservationId);
    const [r] = await this.q<{ id: string }>(
      `SELECT r.id FROM reservations r WHERE r.guest_id = $1 AND r.property_id = $2 AND r.status NOT IN ('cancelled','no_show')
        ORDER BY CASE WHEN r.status = 'checked_in' THEN 0 WHEN r.check_in >= current_date THEN 1 ELSE 2 END,
                 CASE WHEN r.check_in >= current_date THEN r.check_in END, r.check_in DESC
        LIMIT 1`,
      [c.guestId, c.propertyId],
    );
    return r ? this.stay(r.id) : null;
  }

  private async varsFor(s: StayRow): Promise<TemplateVars> {
    const p = await this.property(s.propertyId);
    const [g] = s.guestId
      ? await this.q<{ preferredName: string | null }>(`SELECT preferred_name AS "preferredName" FROM guests WHERE id = $1`, [s.guestId])
      : [];
    return stayVars({
      guestName: s.guestName, preferredName: g?.preferredName, propertyName: p.name, propertyPhone: p.phone, propertyEmail: p.email,
      reference: s.reference, checkIn: s.checkIn, checkOut: s.checkOut, checkInTime: p.checkInTime, checkOutTime: p.checkOutTime,
      roomType: s.roomType, adults: s.adults, children: s.children,
    });
  }

  private guestOnlyVars(c: ConversationRow): TemplateVars {
    const first = (c.preferredName ?? '').trim() || c.guestName.trim().split(/\s+/)[0];
    return {
      guest_name: c.guestName, guest_first_name: first, property_name: c.propertyName,
      property_phone: c.propertyPhone ?? '', property_email: c.propertyEmail ?? '',
    };
  }

  /** The booking's own contact first (it is what the guest gave for this stay), then the profile's. */
  private async contactsFor(c: ConversationRow, reservationId: string | null) {
    let email = c.guestEmail, phone = c.guestPhone;
    if (reservationId) {
      const s = await this.stay(reservationId);
      email = s.guestEmail ?? email;
      phone = s.guestPhone ?? phone;
    }
    return { email: email?.trim().toLowerCase() || null, phone: phone?.trim() || null };
  }

  private defaultOrder(): GuestChannel[] {
    const raw = (process.env.MESSAGE_CHANNELS ?? 'email,whatsapp,sms').split(',').map((s) => s.trim().toLowerCase());
    const list = raw.filter((c): c is GuestChannel => (GUEST_CHANNELS as readonly string[]).includes(c));
    return list.length ? [...new Set(list)] : ['email'];
  }

  private footer(propertyName: string) {
    return `Reply to this email to reach ${propertyName} directly.`;
  }

  private async property(id: string) {
    const [p] = await this.q<{ id: string; name: string; email: string | null; phone: string | null; timezone: string; checkInTime: string; checkOutTime: string }>(
      `SELECT id, name, email, phone, timezone, check_in_time::text AS "checkInTime", check_out_time::text AS "checkOutTime"
         FROM properties WHERE id = $1 AND deleted_at IS NULL`,
      [id],
    );
    if (!p) throw new NotFoundException('Property not found');
    return p;
  }

  private check(problems: string[]) {
    if (problems.length) throw new BadRequestException(problems.join(' '));
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    const manager = this.tenant.getManager();
    await manager.query(`SAVEPOINT template_write`);
    try {
      const out = await fn();
      await manager.query(`RELEASE SAVEPOINT template_write`);
      return out;
    } catch (e: any) {
      await manager.query(`ROLLBACK TO SAVEPOINT template_write`);
      if (e?.code === '23505') throw new ConflictException('This property already has a template by that name.');
      throw e;
    }
  }

  private userId(): string | null {
    return this.tenant.get()?.userId ?? null;
  }

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property first.');
    return v;
  }
}
