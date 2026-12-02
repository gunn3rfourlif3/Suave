# Go-live checklist

Tick each box before the first real guest's booking goes through Suave. The
order is roughly the order the items take time: accounts and paperwork first
(they take days to weeks), then the server, then the rehearsal. Details for
the technical steps are in `DEPLOY.md`; what Suave does not do yet is in
`KNOWN_GAPS.md`.

Owner of each item: **V** = Vernon, **A** = his accountant or lawyer,
**P** = the pilot property.

## 1. Business and legal (start now: these take the longest)

- [ ] **V** Peach Payments merchant account applied for and approved, on the
      Payments API (COPYandPAY) with pre-authorisation and capture enabled for
      card-not-present lodging. Ask Peach how long a lodging pre-authorisation
      can be held (Suave assumes 7 days) and for the live API host.
- [ ] **V** Peach **live** entity id, access token and webhook secret
      received; kept in the password manager, never in the repo or chat.
- [ ] **V** Information Officer named (POPIA s55) and registered with the
      Information Regulator; deputy if any.
- [ ] **V/A** Privacy policy published: what guest data is collected (including
      ID numbers and care notes with consent), why, who processes it (Peach,
      email and WhatsApp providers, hosting, error tracker), where it is
      stored, the retention periods, and how to ask for access or erasure.
- [ ] **V/A** Retention periods confirmed or changed (care notes 30 days and
      ID 90 days after the last stay; profiles 5 years idle; enquiries 1
      year) and set in `.env.prod` if changed.
- [ ] **V/A** Terms for operators (the property's agreement with Suave),
      including the operator–processor agreement POPIA requires (s21).
- [ ] **P/A** Booking terms for guests on the property's booking site
      (Properties → Booking site → terms), with the cancellation policies.
- [ ] **A** VAT on deposits: confirm whether VAT is due when a deposit is
      received (Suave declares it when the night is charged).
- [ ] **A** Tourism levy shown outside VAT: confirm.
- [ ] **A** Tax invoices above R5 000: decide whether guests' addresses must be
      collected (Suave asks only when invoicing a company).

## 2. Domain, email and hosting

- [ ] **V** Platform domain chosen and registered.
- [ ] **V** Hosting: a VPS (South African data centre preferred) to `DEPLOY.md`
      §1, with firewall, SSH by key, automatic security updates.
- [ ] **V** DNS: `@`, `www`, `app`, `api` and `*` A records to the server
      (`DEPLOY.md` §2).
- [ ] **V** SMTP account for `SMTP_FROM`'s domain, with **SPF, DKIM and DMARC
      aligned**; send a test OTP to Gmail and Outlook and confirm it lands in
      the inbox, not spam.
- [ ] **V** Error tracker account (Sentry EU region or GlitchTip) and its DSN.
- [ ] **V** Uptime monitor on `https://api.<domain>/api/health/ready`.
- [ ] **V** Off-box backup storage (e.g. Backblaze B2 via rclone) and a GPG
      key for `BACKUP_GPG_RECIPIENT`, its private key kept off the server.
- [ ] **V** `PII_ENCRYPTION_KEY` generated and stored in the password manager.
- [ ] **V** Optional: inbound mail relay for guest replies; WhatsApp Cloud API
      number and Meta-approved templates (`suave_otp`, and one utility
      template per message template).

## 3. Release candidate proven

- [ ] **V** `build` pushed; **CI green**: API (lint, typecheck, migrate, seed
      twice, every spec including the database and e2e ones), web build,
      Docker images, compose and Caddyfile validation. A skipped test is not a
      passing test.
- [ ] **V** `next` upgraded off 14.2.35, or the decision to go live on it
      written down with a date to upgrade (`KNOWN_GAPS.md` §4).
- [ ] **V** Tagged release (e.g. `v1.0.0-rc1`) merged to `main`.

## 4. Staging rehearsal (same compose file, a throwaway domain)

- [ ] Stack up from the tag; `migrate` succeeds; `/api/health/ready` is 200.
- [ ] Demo seed loaded **on staging only**; walk every screen as each role
      (owner, manager, front desk, housekeeping on a phone, maintenance):
      Today, calendar (book, move, cancel), guests (care notes with consent,
      ID reveal, erase), folio and checkout (invoice printed and emailed),
      housekeeping board, maintenance, inbox and templates, rates, reports,
      channels, property settings.
- [ ] Peach **sandbox**: a website booking with a deposit confirms itself;
      a guarantee is held and released on cancel; a damage hold is captured;
      a refund returns to the card; the webhook arrives and is applied once.
- [ ] Booking site on `book.<slug>.<domain>` and on a test own-domain:
      certificate issued, property branding, search, quote, book, pay.
- [ ] iCal: one test Airbnb and one Booking.com listing linked both ways;
      a booking on each side appears on the other; a clash is flagged.
- [ ] An OTP email and a booking confirmation received in Gmail and Outlook.
- [ ] Error tracker receives a test event (a deliberate 500 on staging) with
      no guest data in it.
- [ ] `deploy/backup.sh` run, then `deploy/restore-test.sh` passes.
- [ ] A cross-property check: a second onboarded operator sees none of the
      first one's guests, bookings or money.

## 5. Production

- [ ] `.env.prod` filled from the password manager; `chmod 600`.
- [ ] Stack up; health and readiness green; certificates issued for `app.`
      and `api.`.
- [ ] Backups in cron, first nightly backup present on and off the box;
      `restore-test.sh` passes on it.
- [ ] Peach switched to **live** (`PEACH_MODE=live`, live host, entity,
      token, webhook secret) and its webhook URL set in the Peach dashboard.
- [ ] One live card transaction of a small amount, then refunded.
- [ ] **No demo seed in production.**

## 6. The pilot property

- [ ] **P** Pilot property agreed, with a named owner and go-live date, and
      what happens to bookings already in their old system.
- [ ] **V** Onboarded with `dist/cli/onboard.js` (owner and staff).
- [ ] **P** Property set up in the app: legal name, VAT number, invoice
      prefix, levy, deposit and damage hold; room types and rooms; policies,
      plans, seasons and prices; message templates checked; booking site and
      terms; staff signed in once each.
- [ ] **P** Existing future bookings entered (or imported through iCal) and
      checked against the old system night by night.
- [ ] **P** Channels: Airbnb/Booking.com calendars linked both ways and the
      first sync clean.
- [ ] **P** A first real booking taken end to end, and the first night audit
      and checkout watched together.
- [ ] **V** A support route agreed with the property (who to call, when).
