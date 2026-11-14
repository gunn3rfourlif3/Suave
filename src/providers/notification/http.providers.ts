import { Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { ChannelProvider, Channel, DeliveryRequest, DeliveryResult } from './notification-provider.interface';

/**
 * SMTP email via nodemailer — used when SMTP_HOST is set. Ideal when the
 * destination mailbox lives on the same provider (e.g. HostAfrica): the sending
 * domain's own SPF/DKIM authorise the mail server, so delivery to your own inbox
 * doesn't depend on third-party domain authentication.
 */
export class SmtpEmailProvider implements ChannelProvider {
  readonly channel: Channel = 'email';
  private readonly logger = new Logger('Notify:email:smtp');
  /**
   * Default sender, with a display name.
   *
   * SMTP_FROM is a bare address, so every email arrived showing only
   * "reservations@kloofhouse.co.za" — and a client with no display name to work from
   * invents an avatar out of the address, which is where the mystery green
   * monogram came from. SMTP_FROM_NAME is kept separate rather than folded into
   * SMTP_FROM because other code reads that variable expecting a bare address.
   */
  private readonly from = (() => {
    const addr = process.env.SMTP_FROM ?? process.env.SENDGRID_FROM ?? 'no-reply@suave.test';
    const name = (process.env.SMTP_FROM_NAME ?? '').trim();
    return name && !addr.includes('<') ? `${name} <${addr}>` : addr;
  })();
  private readonly port = Number(process.env.SMTP_PORT ?? 587);
  private readonly transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: this.port,
    // 465 is implicit TLS; 587/25 start plaintext then STARTTLS. Honour an
    // explicit SMTP_SECURE override for edge cases.
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : this.port === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? '' } : undefined,
    // Shared-hosting mail servers often present a cert for the server hostname
    // (e.g. daNN.host-ww.net) even when you connect via a friendly alias
    // (mail.yourdomain). SMTP_SERVERNAME verifies TLS against the cert's real
    // name while still connecting to SMTP_HOST. SMTP_TLS_INSECURE=true disables
    // cert-name verification entirely (last resort — still encrypted).
    tls: (process.env.SMTP_SERVERNAME || process.env.SMTP_TLS_INSECURE === 'true')
      ? {
          ...(process.env.SMTP_SERVERNAME ? { servername: process.env.SMTP_SERVERNAME } : {}),
          ...(process.env.SMTP_TLS_INSECURE === 'true' ? { rejectUnauthorized: false } : {}),
        }
      : undefined,
  });

  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    try {
      const info = await this.transport.sendMail({
        from: req.from
          ? (req.from.name ? `${req.from.name} <${req.from.email}>` : req.from.email)
          : this.from,
        to: req.to,
        subject: req.subject,
        text: req.body,
        ...(req.html ? { html: req.html } : {}),
        ...(req.replyTo
          ? { replyTo: req.replyTo.name ? `${req.replyTo.name} <${req.replyTo.email}>` : req.replyTo.email }
          : {}),
      });
      // nodemailer throws only when EVERY recipient is rejected; a partial
      // rejection resolves normally. So the absence of an exception is not
      // proof the recipient was taken — `accepted` is.
      const accepted = (info.accepted ?? []).map(String);
      const rejected = (info.rejected ?? []).map(String);
      if (!accepted.some((a) => a.toLowerCase() === req.to.toLowerCase())) {
        const detail = info.response ?? 'no SMTP response';
        this.logger.error(`relay rejected ${req.to}: ${detail}`);
        return { ok: false, error: `relay rejected recipient: ${detail}`, accepted, rejected };
      }
      return { ok: true, providerRef: info.messageId, accepted, rejected };
    } catch (e: any) {
      this.logger.error(`send failed: ${e.message}`);
      return { ok: false, error: e.message };
    }
  }
}

/**
 * Real HTTP-backed channel providers (dep-free, via global fetch). Each is only
 * selected by the module when its credentials are present; otherwise the console
 * stub is used. Failures are returned as { ok:false } so the delivery log records
 * the error rather than throwing the whole job.
 */
export class SendGridEmailProvider implements ChannelProvider {
  readonly channel: Channel = 'email';
  private readonly logger = new Logger('Notify:email:sendgrid');
  private readonly key = process.env.SENDGRID_API_KEY!;
  private readonly from = process.env.SENDGRID_FROM ?? 'no-reply@suave.test';

  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    try {
      const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: req.to }] }],
          from: req.from
            ? { email: req.from.email, ...(req.from.name ? { name: req.from.name } : {}) }
            : { email: this.from },
          ...(req.replyTo ? { reply_to: { email: req.replyTo.email, ...(req.replyTo.name ? { name: req.replyTo.name } : {}) } } : {}),
          subject: req.subject,
          // Plain text first (fallback), then HTML when provided.
          content: req.html
            ? [{ type: 'text/plain', value: req.body }, { type: 'text/html', value: req.html }]
            : [{ type: 'text/plain', value: req.body }],
          // Don't rewrite links for click-tracking — keeps hrefs clean and lets
          // "click here" anchors stay tidy.
          tracking_settings: { click_tracking: { enable: false, enable_text: false } },
        }),
      });
      if (!res.ok) return { ok: false, error: `sendgrid ${res.status}` };
      return { ok: true, providerRef: res.headers.get('x-message-id') ?? `sg_${Date.now()}` };
    } catch (e: any) {
      this.logger.error(`send failed: ${e.message}`);
      return { ok: false, error: e.message };
    }
  }
}

/**
 * WhatsApp via Meta's Cloud API (direct Graph API — no BSP markup). Used when
 * WHATSAPP_TOKEN + WHATSAPP_PHONE_ID are set. Business-initiated messages use a
 * pre-approved template (req.template); a plain text message is only valid inside
 * an open 24-hour service window. Numbers are sent as digits (E.164 without '+').
 */
export class WhatsAppCloudProvider implements ChannelProvider {
  readonly channel: Channel = 'whatsapp';
  private readonly logger = new Logger('Notify:whatsapp:cloud');
  private readonly token = process.env.WHATSAPP_TOKEN!;
  private readonly phoneId = process.env.WHATSAPP_PHONE_ID!;
  private readonly lang = process.env.WHATSAPP_TEMPLATE_LANG ?? 'en';

  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    const to = req.to.replace(/[^\d]/g, '');
    if (!to) return { ok: false, error: 'no whatsapp number' };

    const payload = req.template
      ? {
          messaging_product: 'whatsapp',
          to,
          type: 'template',
          template: {
            name: req.template.name,
            language: { code: req.template.lang ?? this.lang },
            components: this.components(req.template),
          },
        }
      : { messaging_product: 'whatsapp', to, type: 'text', text: { body: req.body } };

    try {
      const res = await fetch(`https://graph.facebook.com/v20.0/${this.phoneId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: json?.error?.message ?? `whatsapp ${res.status}` };
      return { ok: true, providerRef: json?.messages?.[0]?.id ?? `wa_${Date.now()}` };
    } catch (e: any) {
      this.logger.error(`send failed: ${e.message}`);
      return { ok: false, error: e.message };
    }
  }

  /** Body params fill {{1}},{{2}}…; an 'auth' template adds the copy-code button. */
  private components(t: NonNullable<DeliveryRequest['template']>): unknown[] {
    const components: unknown[] = [
      { type: 'body', parameters: t.vars.map((text) => ({ type: 'text', text })) },
    ];
    if (t.kind === 'auth' && t.vars[0]) {
      components.push({
        type: 'button',
        sub_type: 'copy_code',
        index: '0',
        parameters: [{ type: 'coupon_code', coupon_code: t.vars[0] }],
      });
    }
    return components;
  }
}

export class TwilioSmsProvider implements ChannelProvider {
  readonly channel: Channel = 'sms';
  private readonly logger = new Logger('Notify:sms:twilio');
  private readonly sid = process.env.TWILIO_ACCOUNT_SID!;
  private readonly token = process.env.TWILIO_AUTH_TOKEN ?? '';
  private readonly from = process.env.TWILIO_FROM ?? '';

  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    try {
      const auth = Buffer.from(`${this.sid}:${this.token}`).toString('base64');
      const body = new URLSearchParams({ To: req.to, From: this.from, Body: `${req.subject}\n${req.body}`.trim() });
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${this.sid}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: json?.message ?? `twilio ${res.status}` };
      return { ok: true, providerRef: json.sid };
    } catch (e: any) {
      this.logger.error(`send failed: ${e.message}`);
      return { ok: false, error: e.message };
    }
  }
}
