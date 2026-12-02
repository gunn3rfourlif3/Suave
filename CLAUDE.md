# Suave — working notes for Claude

Read this first. It's the context a new session doesn't have.

## What this is

**Suave** — a property management system for upmarket, owner-operated boutique
hotels, villas and short-term rentals. Rooms, rates, reservations, folios,
housekeeping, guest messaging, a branded direct-booking site and iCal sync.

It reuses the platform core of **Locare** (repo PMS0.3: tenancy, auth,
branding, hosts, PII crypto, notifications, storage). Every file copied from
PMS0.3 is recorded in `PLATFORM_SYNC.md` with the commit it came from, so fixes
can flow in either direction. PMS0.3 is read-only from here: never edit it.

The build follows `docs/BUILD_PLAN.md`, one day at a time.

## Layout

```
src/                NestJS 11 API
  common/           tenancy (RLS), security/pii-crypto, config, observability,
                    queue, email, phone, webhooks, database
  modules/          auth, identity, me, branding, hosts, media, api-keys,
                    properties (properties, room types, rooms),
                    rates (plans, seasons, cancellation policies, prices, quotes),
                    reservations (status machine, hold expiry job),
                    guests (profiles, occasions, consents, encrypted ID and care notes),
                    today (the Today screen's single read),
                    ledger (chart of accounts, folios, the night audit job),
                    payments (card links, holds, captures, refunds, webhooks),
                    billing (checkout, settling, tax invoices, credit notes, receipts)
                    housekeeping (room status, tasks, maintenance tickets, the board)
                    messaging (templates, automations, guest inbox, reply webhooks)
                    booking (the public direct booking site and its settings)
                    ical (channel calendar export and import, the sync job)
                    reports (occupancy, ADR, RevPAR, channel mix, booking pace)
                    retention (POPIA retention job, guest erasure on request)
                    (+ hospitality modules as the plan adds them)
  providers/        notification (cascade), storage, payment (Peach, dev)
  cli/              onboard.ts: new operator, owner, staff, chart (no sign-up screen in v1)
web/                Next.js 14 App Router + Tailwind (port 3101)
test/               Jest specs (test/support/expected-grants.ts: the grants list)
scripts/            seed.ts, demo-history.ts (the seed's reports data)
deploy/             compose.prod.yml, Caddyfile, backup.sh, restore-test.sh
.github/workflows/  ci.yml (Postgres and Redis services; DB specs run there)
docs/               BUILD_PLAN.md, DEPLOY.md, GO_LIVE_CHECKLIST.md, KNOWN_GAPS.md
```

## Non-negotiables

**Tenant isolation is enforced by Postgres RLS, keyed on `app.current_vendor_id`.**
Queries run inside a transaction that sets it. Every tenant table gets its RLS
policy (ENABLE and FORCE) **and** `GRANT … TO suave_app` in the same migration
as the table. A table without the grant fails at runtime with "permission
denied", never at build or typecheck.

**One request, one connection.** Services run on the request transaction's
single pg client, so never `Promise.all` queries through `TenantContextService`:
pg warns today and pg@9 refuses overlapping queries on one client. Await them
in turn. (Pool-level `DataSource` queries are fine in parallel.)

**Raw SQL goes through `rowsOf`.** TypeORM's `manager.query()` returns plain
rows for SELECT and INSERT but `[rows, rowCount]` for UPDATE and DELETE, so
`const [row] = await q('UPDATE … RETURNING …')` binds the rows array and
`row.id` is undefined. Every raw-SQL service's `q()` (and the seed's) pipes
through `src/common/database/rows.ts`; a new one must too.

**Platform-wide reads go through `SECURITY DEFINER` functions.** Outside a
tenant context a direct `SELECT … FROM vendors` returns zero rows under RLS and
reads like missing data, not missing access. **Quote camelCase columns in
`RETURNS TABLE`**: unquoted identifiers fold to lowercase and every caller
silently reads `undefined`.

**A foreign key between two tenant tables includes vendor_id.** Postgres
checks foreign keys beneath RLS, so `account_id -> accounts(id)` alone lets a
row under property A point at property B's row if the uuid is known. Reference
`(id, vendor_id)` with a unique index on the parent (see
`1763200000000-LedgerAccountSameVendor.ts`).

**Migrations are written by hand. Never `migration:generate`.** The entities do
not declare the CHECK constraints, composite keys or named indexes the
migrations create, so a generated migration would drop them. (The script was
removed from package.json for this reason.) Date columns are `timestamptz` in
both the migration and the entity.

**The ledger is double-entry and immutable.** Corrections are new postings,
never edits. Money is integer cents.

**The reservation EXCLUDE constraint is Suave's equivalent of the ledger.**
`btree_gist` + `EXCLUDE USING gist (room_id WITH =, stay WITH &&)` for active
statuses. Double bookings must be impossible at the database level, not merely
checked in application code.

`ACTIVE_STATUSES` in `reservation-status.ts` must match the constraint's
WHERE clause; `test/reservation-status.spec.ts` pins it. A write the
constraint may refuse goes through `ReservationsService.guarded()`: a
savepoint, so the 23P01 becomes a 409 and the request transaction stays
usable. Reservations are never deleted (no DELETE grant); they are cancelled.
`expire_holds()` is SECURITY DEFINER and returns only a count; it runs from
the BullMQ scheduler every minute and inline before every booking write.

**Folios and the books are one write.** A folio posting and its ledger
transaction are written together, under the folio's row lock
(`FolioService.post`), with `ledger_entries.entity_ref = 'folio:<id>'`. The
lines come from the pure `src/modules/ledger/folio.engine.ts`; don't hand-write
ledger lines elsewhere. The model: payments credit **deferred revenue** (2100,
the guest's money not yet earned); a night becomes income only when slept, when
the night audit charges it to the **guest ledger** (1100) against accommodation
income, VAT output and levy payable; every posting is then squared off so the
guest ledger holds only what is owed and deferred revenue only what is paid
ahead (their difference is the folio balance). Damage deposits sit in 2000 and
never touch the balance. `folio_postings` is append-only (trigger + SELECT/
INSERT grant); corrections are reversals, at most one per posting
(`uq_folio_postings_reversed_once`). A night is charged once
(`uq_folio_postings_night`); a reversed night is not re-charged by the job, so a
corrected price goes on as an accommodation charge. Nights are spread from
`total_cents` in the sold quote's proportions with cumulative rounding
(`nightCharges`), so they add up to the stay to the cent. The chart's codes live
in `chart.ts`; accounts are created per vendor on first posting (and by the
Folios migration for vendors that existed then). `GET /reservations/:id/folio`
returns `reconciled`: postings and ledger agree. `test/folio-engine.spec.ts`
proves it over thousands of random folios; keep it passing.

**Card money reaches the folio only when it moves.** `payments` holds each
request (a link the guest opens at `/pay/<token>` on the web app) and
`payment_events` is its append-only history. A deposit or balance is a sale:
on success it posts a folio payment. A card guarantee or damage hold is a
pre-authorisation: nothing is posted until it is captured (a guarantee then
posts a payment, a damage hold a deposit held), and a release posts nothing,
because nothing ever moved. Rules are pure in
`src/modules/payments/payment.rules.ts` (`test/payment-rules.spec.ts`); card
refunds are bounded by the folio's credit (or deposit held), checked under the
folio lock before the gateway is called. Outcomes arrive from the guest's
browser and from the webhook; each gateway transaction is applied once
(`uq_payment_events_applied`), so replays and duplicates do nothing. A gateway
refusal is answered with `outcome: 'failed'`, not thrown, so its event is kept.
The payment webhook fails closed (no secret, nothing accepted); do not use the
copied `WebhookSignatureGuard` for money, it skips verification when its
secret is unset. Cancelling a booking closes its links and releases holds
unless `releaseHolds: false`; a no-show keeps them. `PaymentReleaseProcessor`
(every 5 min) closes unused links and releases holds on lapsed provisional
bookings through SECURITY DEFINER `expire_payment_links()` and
`authorizations_to_release()`. Gateways: `PAYMENT_PROVIDER=dev` (no network;
amounts ending in 51 cents decline; refused in production) or `peach`
(COPYandPAY + CP/RV/RF; sandbox host only unless `PEACH_MODE=live` in
production). Never live keys in the repo or `.env.example`.

**Checkout settles the folio, and a settled folio is closed.**
`POST /reservations/:id/checkout` (BillingService) is one transaction: charge
every night of the stay (early leavers too; shorten the stay first to give
nights back), take the payment and deposit decision it was given, refuse if
the guest still owes (unless an owner/manager passes `leaveBalanceOpen`),
then close unpaid links and release card holds (gateway calls come after
every refusal, because they cannot roll back), mark the stay `checked_out`,
and settle. Settling needs a departed/cancelled/no-show stay with balance 0
and no deposit held (`settleProblems` in `src/modules/billing/invoice.rules.ts`);
credit or a deposit still held leaves the folio open with the reason. A
settled folio refuses postings (`FolioService.post`) except card money the
gateway has moved, which reopens it; owners and managers reopen by hand
(`POST …/folio/reopen`, logged on the booking's history). The web's "Check
out" button goes to the checkout panel; the bare status route still accepts
`checked_out` but settles nothing, so don't build on it.

**Invoices are immutable and numbered without gaps.** `invoices` is
append-only (trigger + SELECT/INSERT grant); a wrong one is cancelled by a
credit note naming it (`credits_id`, once, same folio) and a new invoice
follows. Settling again reuses the live invoice when its lines, totals and
recipient are unchanged (`sameContent`), so repeat settles issue nothing.
Numbers are `<prefix>-INV-00001` / `<prefix>-CN-00001` per property, from
`invoice_sequences` bumped in the same transaction (a rolled-back checkout
gives its number back). The document is stored whole (`invoices.document`)
so a later change to the property's name or VAT number never rewrites one.
"Tax invoice" only when the property has a VAT number (`properties.vat_number`,
10 digits starting with 4); otherwise "Invoice". The tourism levy is its own
line with no VAT. Lines come from the pure `invoiceContent()` over the
folio's postings (a reversed posting and its reversal are both left off);
`test/invoice-rules.spec.ts` proves invoice totals and balance agree with the
folio over thousands of random folios. Invoices, credit notes and receipts
render through `src/modules/billing/document.render.ts`, one HTML that is both
the email body and the printed page (tables, inline styles, `esc()` on
everything a person typed). Every email attempt is recorded in
`document_deliveries` (accepted or the error); a failed email never undoes a
checkout. The web shows documents at `/print/invoice/<id>` and
`/print/receipt/<postingId>` in a sandboxed, script-less iframe.

**A room's housekeeping status lives on the room, its history beside it.**
`rooms.hk_status` is dirty, clean, inspected or out_of_order; every change goes
through `HousekeepingService.move()`, which writes the column and an
append-only `room_status_events` row together under the room's row lock.
Who may move a room where is in the pure
`src/modules/housekeeping/housekeeping.rules.ts` (`roomTransitionProblem`):
housekeeping cleans, only an owner or manager signs off an inspection (not the
person who cleaned), the desk may mark a ready room dirty, and only owners,
managers and maintenance take a room out of order (with a reason) or bring it
back, always as dirty. `web/lib/housekeeping.ts` mirrors it for the buttons;
`test/web-housekeeping.spec.ts` fails if they drift. Checking a guest out
(`ReservationsService.setStatus` to `checked_out`, so checkout too) makes the
room dirty and adds one departure clean due today (`uq_tasks_room_kind_day`
makes a replay add nothing); checking in to a room that is not ready returns
a warning, not a refusal. **Out of order stops sales**: `outOfOrderProblem`
refuses a booking, move or confirmation arriving before
`out_of_order_until` (the first night back; no date means until further
notice), and availability reports such a room as not free. Taking a room out
warns about the bookings in the way rather than refusing, because a burst
geyser is real whether or not the room is sold. A maintenance ticket can take
its room out of order (`rooms.out_of_order_ticket_id`); resolving or
cancelling that ticket brings the room back as dirty, unless another open
ticket is keeping it out. Task and ticket assignees are keyed through
`memberships (vendor_id, user_id)`, so the database refuses work given to
someone who does not work for the vendor. The board (`GET
/housekeeping/board`) carries no guest names, only the party and a VIP flag,
so every staff role may read it. Tasks and tickets are cancelled, never
deleted (no DELETE grant).

**Guest messaging keeps every word and every delivery attempt.** One
`conversations` row per guest per property; `messages` holds what went out
(by hand or automation), what came in, and internal notes. A message's words
are fixed when written: suave_app may INSERT and update only the delivery
columns (status, channel, recipient, attempts, error, provider_ref, sent_at),
and nothing is deleted (templates are switched off, not removed). Rules are
pure in `src/modules/messaging/messaging.rules.ts`
(`test/messaging-rules.spec.ts`), and `web/lib/messaging-shared.ts` is its
hand copy for triggers, channels and placeholders (same spec fails on drift).
Sending goes through `sendThrough`, the notification cascade that keeps each
leg's answer: a template's channel order (email, WhatsApp, SMS), WhatsApp only
inside the guest's 24-hour window or with an approved Meta template
(`{{1}}` first name, `{{2}}` property, `{{3}}` the message), a channel with no
contact dropped before trying. Placeholders (`{{guest_first_name}}` …) are
filled server-side from the booking; an unknown one is refused. Marketing
templates need `guests.marketing_consent`. **Automations reach a stay once**:
`MessageAutomationProcessor` runs every 10 minutes, takes candidates from
SECURITY DEFINER `messaging_due()`, and `automationProblem()` decides with the
property's own clock (pre-arrival from its day and hour until the day before
arrival, or the arrival morning for offset 0; post-stay for two days; a
confirmation within 48 hours of confirming). The message row is inserted
before sending, and `uq_messages_automation (reservation_id, template_id)`
makes a second worker or a retry find it claimed. A property gets the default
templates the first time its templates are read (and from the seed). **Replies
come in by webhook, fail closed**: `/api/webhooks/messages/email|sms` take
Suave's own shape `{from, to[], subject, text, id}` signed with
`MESSAGE_INBOUND_SECRET` (HMAC of the raw body, `x-suave-signature`);
`/whatsapp` is Meta's (GET handshake with `WHATSAPP_VERIFY_TOKEN`,
`x-hub-signature-256` with `WHATSAPP_APP_SECRET`). An email reply finds its
thread by the token in `guests+<token>@INBOUND_EMAIL_ADDRESS`; WhatsApp and SMS
by the last thread that wrote to that number (`conversation_for_recipient`).
Unroutable messages are logged and dropped, never guessed. A gateway id is
recorded once (`uq_messages_inbound_ref`). Housekeeping and maintenance never
see the inbox.

**The booking site has no session and finds its tenant by host.** One
`booking_sites` row per property (switched on by an owner or manager at
`PUT /properties/:id/booking-site`; never deleted, switched off). The web app
sends its brand key (`brandKeyFromHost`, or `?site=` for previews) to
`/api/public/booking/site|availability|reservations`; SECURITY DEFINER
`booking_sites_for_key()` returns ids only (a property's own `domain` first,
else every enabled site of the vendor whose slug or custom domain it is), and
the pure `pickSite` chooses; everything after runs in that vendor's RLS via
`TenantRunner`, like the payment page. A booking is a `hold` of the site's
`hold_minutes` with `source = 'website'` and a payment asked for at once
(`paymentAsk`: the deposit share, the whole stay, or a card guarantee; a
deposit with no share set falls back to a guarantee). **The payment
succeeding confirms it**: `PaymentsService.confirmWebsiteHold` turns a
website hold into confirmed when its deposit is paid or guarantee held; desk
holds are never confirmed by money. A guest who walks away leaves a hold that
lapses through `expire_holds()`. Pressing Book twice makes one booking: the
browser sends a `requestKey` and `uq_reservations_request_key` refuses a
second. A price that moved since the search is refused with
`code: 'price_changed'` and the new total, never sold silently. Rooms are
chosen by the API (the first free of the type, the next on a 23P01); the
site never names rooms or shows stock beyond "the last one". A property's
own domain (`booking_sites.domain`, globally unique, bare, via
`normaliseCustomDomain`; `booking_domain_taken()` also refuses any vendor's
back-office domain) gets a certificate (`tls_host_allowed`) and the
property's name and brand colour (`public_branding`), both replaced in
`1764200000000-BookingSites.ts` with unchanged signatures. Rules are pure in
`src/modules/booking/booking.rules.ts` (`test/booking-rules.spec.ts`).

**Calendar sync never double-books and never loops.** Each room has a secret
`rooms.ical_token`; `/api/public/ical/<token>/<channel>.ics` (no session,
SECURITY DEFINER `ical_room_for_token()` returns ids only) serves its active
stays and out-of-order time as "Reserved"/"Not available", never a name.
There is one export per channel (`airbnb.ics`, `booking_com.ics`, `all.ics`)
and each leaves out the stays that came from that channel (`exportFor`), so
nothing is sent back where it came from and a stale block cannot keep itself
alive. Imports: `ical_feeds` (one per room and address; the address is a
secret too, so the API only shows it masked) and `ical_events` (what the feed
said, by UID, and what Suave did: `booked`, `conflict`, `echo`, `dismissed`,
`removed`). The pure `src/modules/ical/ical.rules.ts`
(`test/ical-rules.spec.ts`) decides: an event on free nights becomes a
confirmed reservation with the channel as `source`, no price and no guest
profile (`total_cents` 0); a block wholly under Suave's own bookings is an
echo of Suave's export (Booking.com marks every event "CLOSED - Not
available", so all of its events are blocks; Airbnb says "Reserved" for a
booking, which over a Suave booking is always a conflict); anything else over
a booking is a conflict naming the booking in the way, left for a person.
Imports skip the quote, rate rules and out-of-order check (the guest has
booked) but not the EXCLUDE constraint: a 23P01 under a savepoint becomes a
conflict. A channel's date change moves the booking (or records a conflict
and leaves it); an event the feed stops listing cancels its future booking
through `ReservationsService.setStatus`; started or past stays, and ones the
desk cancelled, are the desk's and the feed no longer touches them. A body
that is not a VCALENDAR changes nothing (`feedProblem`), because an error
page read as "no events" would cancel every import. `apply()` holds the
feed's row lock, so the worker and "Sync now" cannot import one event twice.
`IcalSyncProcessor` runs every 5 minutes, reading each feed at most every 30
(`ical_feeds_due()`), and fetches with no transaction open. `IcalFetcher` is
an SSRF boundary: https only, every redirect re-checked, names resolved and
refused if any address is private, 10 s and 2 MB caps;
`ICAL_ALLOW_PRIVATE_HOSTS=true` allows http and localhost in development only.
Owners and managers link feeds and see export addresses; the desk sees
feeds, health and conflicts, syncs and dismisses.

**Reports compute in one pure place.** `src/modules/reports/report.rules.ts`
(`test/report-rules.spec.ts`) holds the definitions; the service only gathers
rooms, stays and out-of-order spans (from `room_status_events`, each move into
out_of_order lasting to the room's next move). Sold = confirmed, checked in or
out; room revenue = `nightCharges` less VAT and levy, so reports and folios
agree to the cent; ADR leaves out unpriced channel imports, RevPAR does not.
Pace counts a stay on the books from `confirmed_at` (or `created_at` for a
stay that skipped confirming) until `cancelled_at`; last year is 364 days back
so weekdays line up. Owners and managers only.

**Every table is in `test/support/expected-grants.ts`, with exactly its
grants.** A new table means a new line there, deliberately. Two specs hold
everything to it: `test/migrations-rls.spec.ts` reads the migrations as text
(no database): each vendor-scoped table has ENABLE and FORCE RLS and a policy
keyed on `app.current_vendor_id` with an identical WITH CHECK, in the same
migration; grants add up to the list; no later migration widens one; every
SECURITY DEFINER function sets `search_path`. `test/rls-isolation.spec.ts`
checks a migrated, seeded database: suave_app is not superuser, cannot bypass
RLS and owns nothing; table and column privileges equal the list; PUBLIC has
nothing; every SECURITY DEFINER function is closed to PUBLIC (Postgres grants
EXECUTE to PUBLIC by default: `REVOKE ALL ON FUNCTION … FROM PUBLIC` in the
migration that creates one); and on every tenant table a vendor sees all of
its own rows and none of another's, an empty vendor and no vendor see
nothing, a row written into another vendor is refused by the policy (42501),
and no UPDATE reaches another vendor's rows. Both run in CI.

**POPIA retention runs itself; erasure is on request.** The pure
`src/modules/retention/retention.rules.ts` (`test/retention-rules.spec.ts`)
decides: care notes go 30 days and the identity document 90 days after the
last stay; a guest idle 1827 days (365 if they never stayed) is erased;
sign-in codes go after 24 hours. Periods come from `RETENTION_*` env, raised
to floors so a typo cannot wipe live data. Nothing is touched while a stay is
live, and a profile with an open folio is not erased. `RetentionProcessor`
runs every 6 hours, vendor by vendor through `TenantRunner`; it never bumps
`guests.updated_at` (that feeds "last activity"). Owners and managers erase
on request (`POST /guests/:id/erase` with a reason, refused while a stay is
live or a folio open): the profile keeps its id and stays but loses name,
contact, preferences, notes, VIP note, identity, care notes and marketing
consent (`ck_guests_erased_empty` refuses any left behind), occasions are
deleted, its bookings' guest name becomes "Erased guest" and contact goes,
and `erase_guest_traces()` (SECURITY DEFINER, the caller's own vendor only)
redacts the guest's message text and document-delivery addresses, which
suave_app cannot rewrite itself. An erased profile is read-only
(`GuestsService.current()` refuses) and cannot take a new booking. Invoices
and consent records stay: VAT records are kept five years by law.

**Rate limits are shared and see the real client.** `ThrottlerModule` counts
in Redis (`src/common/throttle/redis-throttler.storage.ts`, one Lua call,
falls back to in-memory counting when Redis is down; in-memory under jest).
`main.ts` sets Express's `trust proxy` from `TRUST_PROXY`
(`src/common/config/trust-proxy.ts`: private hops in production, none in
development, never "every hop"), because behind Caddy `req.ip` is otherwise
Caddy's and every guest shares one bucket. The web server forwards the
visitor's `X-Forwarded-For` on its branding lookup for the same reason.
Default 120/min per route per client; tighter on sign-in and booking, wider
on branding, iCal export and webhooks.

**Errors reach the tracker with nothing but `SENTRY_DSN`.** Without
`@sentry/node` installed (Suave does not ship it), `ErrorReporter` posts
scrubbed events to the DSN's envelope endpoint (`sentry-envelope.ts`; any
Sentry-compatible collector). `ReportingLogger` sends every `Logger.error`
too, so the jobs' per-item failures are reported; contexts that report for
themselves (the exception filter) are skipped. Unhandled rejections are
reported; an uncaught exception is reported, flushed, and the process exits.
`scrub.ts` redacts guests' care notes, notes, message bodies and identity by
key name, and emails, phones and long digit runs anywhere.

**Links to the API go through `publicApiUrl()`** (`src/common/config/public-api.ts`):
`PUBLIC_API_BASE` is written with and without `/api`, and every route sits
under `/api`.

**Operators are onboarded from the command line.** v1 has no sign-up or
staff screens: `src/cli/onboard.ts` (`npm run onboard -- …`, or
`node dist/cli/onboard.js …` in the API image) creates the vendor, its owner
and staff memberships and the chart of accounts as the owner role, in one
transaction, idempotently (a role already held is never changed). Arguments
are checked by the pure `onboard.rules.ts` (`test/onboard-rules.spec.ts`);
slugs that are platform labels (`app`, `api`, `book`, `www` …) are refused.
`docs/KNOWN_GAPS.md` tracks what v1 does not do; keep it current when a gap
closes or opens.

**Production is `deploy/compose.prod.yml`.** Only Caddy publishes ports. A
one-shot `migrate` service runs migrations as the owner role; `api` starts
after it and connects as `suave_app` (`validate-env` refuses production
without `APP_DATABASE_URL` as suave_app, and warns without `SENTRY_DSN`).
Caddy serves app./api./the bare domain by name and everything else (property
subdomains, book. hosts, own domains) by on-demand TLS, asking
`/api/public/tls-check`. The web image is built with a relative `/api`.
`deploy/backup.sh` (nightly, custom-format dump plus media, optional gpg and
off-box copy) and `deploy/restore-test.sh` (monthly) look after the data.

**The night audit** (`RevenueRecognitionProcessor`) runs hourly, finds stays
with slept, uncharged nights through SECURITY DEFINER
`revenue_recognition_due()` (property timezone decides "slept"), and charges
each inside its own vendor's context via `TenantRunner`.

**E2e specs need Postgres and a sharp binary for this OS.** The repo's
`node_modules` is installed on Windows, so in a Linux VM every `*.e2e.spec.ts`
fails to load `sharp` (via MediaModule) before it can even skip; that is the
environment, not the code.

**PII is encrypted at rest** with the `encryptedJson` transformer
(`src/common/security/pii-crypto.ts`): ID and passport numbers, guests'
special personal information (allergies, health notes), banking. Special
personal information also needs a recorded consent (POPIA). The guests module
writes raw SQL, so it calls `encryptedJson.to()`/`.from()` itself for
`guests.identity` and `guests.special`; only the document kind and last four
digits sit beside them in clear. `ck_guests_special_consent` refuses care notes
without `special_consent_at`, and `guest_consents` is append-only evidence
(suave_app: SELECT, INSERT). Withdrawing consent deletes the notes. A full ID
number is read back only by owners and managers (`GET /guests/:id/identity`). Rotating
`PII_ENCRYPTION_KEY` makes existing data unreadable without a
decrypt-and-re-encrypt migration.

**Auth is passwordless.** OTP (email; WhatsApp when enabled) → JWT
`{sub, vendorId, roles, jti, act?}`. Redis session store keyed on `jti` gives
instant revocation. `/auth/refresh` must preserve `act` when re-minting. OTP
codes are stored hashed. Roles are baked into the JWT at login, so a role
change needs a fresh sign-in. Platform-admin rights come from
`PLATFORM_ADMIN_EMAILS` (bootstrap) plus DB grants.

**Branding resolves from the request Host header, server-side.** The web root
layout stays `force-dynamic`; making it static bakes one host's brand into
every response.

## Database

- One initial migration (`src/common/database/migrations/1763100000000-InitialSchema.ts`)
  replaces Locare's 57. New tables go in new migrations, each carrying its own
  RLS policy and `suave_app` grant.
- `suave_app` is created by that migration, NOBYPASSRLS. Its password is taken
  from `APP_DATABASE_URL` when the migration runs, so no password lives in code.
- SECURITY DEFINER functions rely on the migration role bypassing RLS (it is a
  superuser in the compose stack). Under FORCE RLS a non-superuser owner would
  see nothing through them — keep that in mind when choosing the production
  migration role.
- `ledger_entries` refuses UPDATE, DELETE and TRUNCATE with an error (Locare's
  rules silently did nothing), and a deferred constraint trigger refuses any
  transaction whose debits and credits differ at COMMIT. Tests that touch the
  ledger must roll back (see `test/initial-schema.spec.ts`: one transaction,
  `SET LOCAL ROLE suave_app`, `SET CONSTRAINTS ALL IMMEDIATE` to fire the check).
- Seed: `npm run seed` — Kloof House, `owner@demo.test` (vendor_owner) and
  `frontdesk@demo.test` (front_desk). Idempotent. Adds, once, about four
  months of past stays and two of future bookings (`scripts/demo-history.ts`,
  deterministic, refs `KH-H…`, invented guests at `@guest.test`) so Reports
  has data; the week around the seed day is left to the demo bookings.

## Local development

Ports: Postgres **5434**, Redis **6381**, API **3100**, web **3101**. App DB
role `suave_app`. Locare runs on 5433/6380/3000/3001, so both can run at once.

```bash
docker compose up -d                       # Suave's own stack only
npm run migration:run && npm run seed      # from Day 2
npm run start:dev
npx tsc --noEmit -p tsconfig.build.json    # API typecheck (not plain tsc)
cd web && npx tsc --noEmit                 # web typecheck (from Day 3)
npx jest test/<spec>
npm run lint                               # correctness only, no formatting
```

Do not run `npm run format` over files copied from PMS0.3 (PLATFORM_SYNC.md):
reformatting them buries every future upstream diff.

HTTP-level specs (`*.e2e.spec.ts`) boot the real AppModule as `suave_app`
through `test/support/e2e-app.ts`. Without Redis they fall back to an in-memory
session store and print a warning; that is a partial run, not a pass.
`test/platform-smoke.e2e.spec.ts` touches every platform endpoint: extend it
when a module adds endpoints.

DB-backed specs skip (visibly) when Postgres is not reachable; a skipped test is
not a passing test. Never touch PMS0.3's containers, never run anything against
a production server, and no destructive commands (`down -v`, `rm -rf`,
`git reset --hard`, `migration:revert`).

## Web app (`web/`)

- Brand resolves server-side: `lib/brand-shared.ts` turns the Host into the key
  `public_branding()` understands (`<slug>.suave.test` -> slug, `app.<domain>`
  -> domain, platform hosts -> Suave), and `lib/brand-server.ts` fetches the
  property's theme before the first byte (1.2s timeout, falls back to Seal in
  Cypress). Its host rules must match `src/modules/hosts/host-name.ts`;
  `test/web-brand-host.spec.ts` fails if the two parsers disagree.
- Tokens: semantic Tailwind colours (`bg-brand`, `text-ink`, `bg-card`,
  `border-line`) read CSS variables so a property's branding repaints them;
  literal names (`cypress`, `brass`, `bone` …) are Suave's own and never change.
  The radius and shadow scales are replaced, so `rounded-*` and `shadow-*` do
  nothing by design. Opacity modifiers (`text-muted/70`) do not work on the
  variable colours and fail the build inside `@apply`.
- Fonts are self-hosted from `@fontsource` (no font CDN). Display text is
  `font-display` (Cormorant Garamond, light), UI is Jost.
- The shell's `NAV` lists only screens that exist; each plan day adds its own.
  Items carry the roles that may open them, so housekeeping and maintenance
  see only Housekeeping, Maintenance and Properties, and `/` sends them to
  the board. Main padding is 16px on phones and 44px from `sm` up.
- `web/lib/reservation-status.ts` is a hand copy of the API's status machine
  (`test/web-reservation-status.spec.ts` pins it); `web/lib/grid.ts` holds the
  calendar's pure date and lane arithmetic (`test/web-grid.spec.ts`).
- Guests: a booking links to a profile by `guestId`, else by email, else a
  new profile; name and phone never merge two people. `reservations.guest_id`
  is nullable (iCal imports may have no profile) but the API always sets it.
  `web/lib/guests.ts` holds display labels only; the rules live in
  `src/modules/guests/guest.rules.ts`. Today's numbers come from the pure
  `src/modules/today/today.rules.ts` (`test/today-rules.spec.ts`).
- `web/lib/beds.ts` is a hand copy of `src/modules/properties/room-type.rules.ts`
  (web/ cannot import from src/); `test/web-beds.spec.ts` fails if they drift.
- `next@14.2.35` is the last 14.x and npm audit lists unpatched advisories
  against it (mostly image optimiser, rewrites, server actions, which Suave does
  not use). Upgrading to a supported major is on the go-live list.
- The booking site is `web/app/book` (public, bare, no Suave chrome). On a
  guest host `web/middleware.ts` rewrites every path but `/pay`, `/_next`
  and `/api` into `/book`, so the back office is unreachable there, and sets
  `x-suave-surface: booking` for the root layout, because `usePathname()`
  reports the address bar (`/`), not the rewrite. `book.` hosts are decided
  by `web/lib/booking-host.ts` alone (`test/web-booking-host.spec.ts`); a bare
  domain is asked of the API once a minute (`matchedBy === 'domain'`), and a
  failed lookup serves the back office. The site's own calls carry no token
  (`web/lib/booking.ts`), so staff testing in a signed-in browser see what a
  guest sees.
- `/channels` is calendar sync (conflicts first, then each room's export
  addresses and the feeds it reads); `/reports` is owners' and managers'.
  `web/lib/ical.ts` copies the API's channel labels and `sourceFromUrl`
  (`test/web-ical.spec.ts` pins them). Charts are hand-drawn SVG: one series
  without a legend, two with a legend, end labels and last year dashed, a
  "Show as a table" under each.
- Don't `npm install` in a Linux VM straight into this Windows checkout: Next's
  SWC binary is per-platform. Checks run in a scratch copy.

## Conventions

- Prices are entered and stored VAT-inclusive (SA consumer pricing); VAT is
  carved out with `vatInside`, never added. The quote engine
  (`src/modules/rates/quote.engine.ts`) is pure: reuse it, don't re-price.
- Read `date` columns with `to_char(col, 'YYYY-MM-DD')`: node-postgres turns a
  date into a JS Date at the server's local midnight, which shifts a night.
- South African English. ZAR. `en-ZA` dates. Phones in E.164
  (`src/common/phone/e164.ts`). VAT 15%; optional tourism levy.
- Comments explain **why**, not what.
- **Never add `Co-Authored-By:` or `Claude-Session:` trailers to commits.**
- Vernon runs all git and docker commands himself. Write them out; don't assume
  they've been run.
- Copying from PMS0.3: record the file and `git --no-optional-locks -C <PMS0.3>
  rev-parse --short HEAD` in `PLATFORM_SYNC.md`, and read PMS0.3's CLAUDE.md
  first: its gotchas apply here too.
- Payments: Peach Payments (pre-authorise and capture) behind the payment
  provider interface. Sandbox or the dev provider only in development; never
  live keys in the repo or in `.env.example`.

## Brand: "Seal in Cypress"

Cypress `#1F2A24` (app bar, primary buttons, confirmed bookings) · Bone
`#F2EDE4` (page) · Paper `#FBF8F3` (cards, 1px Linen `#E3DACB` border) · Brass
`#B08D57` (accent: seal ring, active-nav underline, one highlighted tile;
**never text on Bone**) · Clay `#8C5A3C` (in progress) · Hold `#EADBC1`
(provisional bookings) · Ink-muted `#5E625B` · Mist `#A9B3AA` and Sand
`#C9BFAE` (text on Cypress) · Success `#2F6B4A`.

Cormorant Garamond for display (light weight, italic for emphasis); Jost for
UI. Square corners, no shadows, no gradients — in the app and in email.
Wordmark "SUAVE" in Cormorant, tracked 0.32em. 76px Cypress top bar; page
padding 44px.

## Scope decisions

- South Africa first. Owner-operated properties only in v1; owner statements
  and payouts are Phase 2. Direct booking plus iCal; a channel manager is
  Phase 2.
- Guests are not app users in v1 (no membership, no JWT). Staff roles:
  `vendor_owner`, `manager`, `front_desk`, `housekeeping`, `maintenance`, plus
  `platform_admin`.
