import { Logger } from '@nestjs/common';

/**
 * Fail-fast configuration guard. In production the app REFUSES TO BOOT if a
 * security-critical setting is still on its insecure development default —
 * silently shipping "change-me-in-prod" is how real breaches happen.
 * In development the same problems are logged as warnings.
 */
export function validateEnv(): void {
  const logger = new Logger('Config');
  const isProd = process.env.NODE_ENV === 'production';
  const errors: string[] = [];
  const warns: string[] = [];

  const require = (name: string, badValues: string[] = []) => {
    const v = process.env[name];
    if (!v || badValues.includes(v)) {
      (isProd ? errors : warns).push(`${name} is unset or still a development default`);
    }
  };

  require('JWT_SECRET', ['change-me-in-prod']);
  require('PII_ENCRYPTION_KEY');       // guest ID, special personal information, banking
  require('DATABASE_URL');
  require('REDIS_URL');
  // Without its own URL the API falls back to DATABASE_URL, the owner role,
  // which bypasses RLS: every vendor would see every other vendor's guests.
  if (isProd) {
    const app = process.env.APP_DATABASE_URL;
    let user = '';
    try { user = app ? decodeURIComponent(new URL(app).username) : ''; } catch { user = ''; }
    if (!app) errors.push('APP_DATABASE_URL must be set in production (the API must not connect as the owner role)');
    else if (user !== 'suave_app') errors.push('APP_DATABASE_URL must connect as suave_app, the role RLS applies to');
    if (!process.env.SENTRY_DSN) warns.push('SENTRY_DSN is unset: errors in production will only reach the container log');
  }

  // OTP codes must never be printed to logs in production, and at least one
  // channel in the delivery cascade must actually have a provider configured.
  const channels = (process.env.OTP_CHANNELS ?? process.env.OTP_CHANNEL ?? 'console')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const ready: Record<string, boolean> = {
    email: !!(process.env.SMTP_HOST || process.env.SENDGRID_API_KEY), // SMTP or SendGrid
    sms: !!process.env.TWILIO_ACCOUNT_SID,
    whatsapp: !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID),
    console: !isProd,
  };
  if (channels.includes('console')) {
    (isProd ? errors : warns).push('OTP delivery includes "console", which prints one-time codes to the logs — use whatsapp/email/sms with a provider configured');
  }
  if (channels.filter((c) => ready[c]).length === 0) {
    (isProd ? errors : warns).push(`OTP delivery cascade [${channels.join(',')}] has no configured provider — set SMTP_HOST or SENDGRID_API_KEY (email), WHATSAPP_TOKEN + WHATSAPP_PHONE_ID (whatsapp), or TWILIO_ACCOUNT_SID (sms)`);
  }
  // Card payments. The payment webhook fails closed (it refuses everything
  // without its secret), so a missing secret means payments that never
  // confirm, not payments that confirm unverified.
  const gateway = (process.env.PAYMENT_PROVIDER ?? (isProd ? 'peach' : 'dev')).toLowerCase();
  if (gateway === 'peach' && !/^[0-9a-f]{64}$/i.test(process.env.PEACH_WEBHOOK_SECRET ?? '')) {
    (isProd ? errors : warns).push('PEACH_WEBHOOK_SECRET must be the 64-character hex key from the Peach dashboard; payment webhooks are refused without it');
  }
  if (gateway === 'dev' && isProd) errors.push('PAYMENT_PROVIDER=dev approves every card and is refused in production');
  if (isProd && !/^https:\/\//.test(process.env.WEB_BASE ?? '')) {
    errors.push('WEB_BASE must be the https address of the web app: guests\' payment links are built from it');
  }
  if (isProd && !process.env.CORS_ORIGINS) {
    errors.push('CORS_ORIGINS must list the allowed browser origins in production');
  }

  warns.forEach((w) => logger.warn(w));
  if (errors.length) {
    logger.error('Refusing to start with an insecure production configuration:');
    errors.forEach((e) => logger.error(`  • ${e}`));
    throw new Error('Insecure production configuration');
  }
}
