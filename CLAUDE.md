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
  modules/          auth, identity, me, branding, hosts, media, api-keys
                    (+ hospitality modules as the plan adds them)
  providers/        notification (cascade), storage
web/                Next.js 14 App Router + Tailwind (from Day 3)
test/               Jest specs
docs/               BUILD_PLAN.md and design notes
```

## Non-negotiables

**Tenant isolation is enforced by Postgres RLS, keyed on `app.current_vendor_id`.**
Queries run inside a transaction that sets it. Every tenant table gets its RLS
policy (ENABLE and FORCE) **and** `GRANT … TO suave_app` in the same migration
as the table. A table without the grant fails at runtime with "permission
denied", never at build or typecheck.

**Platform-wide reads go through `SECURITY DEFINER` functions.** Outside a
tenant context a direct `SELECT … FROM vendors` returns zero rows under RLS and
reads like missing data, not missing access. **Quote camelCase columns in
`RETURNS TABLE`**: unquoted identifiers fold to lowercase and every caller
silently reads `undefined`.

**The ledger is double-entry and immutable.** Corrections are new postings,
never edits. Money is integer cents.

**The reservation EXCLUDE constraint is Suave's equivalent of the ledger.**
`btree_gist` + `EXCLUDE USING gist (room_id WITH =, stay WITH &&)` for active
statuses. Double bookings must be impossible at the database level, not merely
checked in application code.

**PII is encrypted at rest** with the `encryptedJson` transformer
(`src/common/security/pii-crypto.ts`): ID and passport numbers, guests'
special personal information (allergies, health notes), banking. Special
personal information also needs a recorded consent (POPIA). Rotating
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
  `frontdesk@demo.test` (front_desk). Idempotent.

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
```

DB-backed specs skip (visibly) when Postgres is not reachable; a skipped test is
not a passing test. Never touch PMS0.3's containers, never run anything against
a production server, and no destructive commands (`down -v`, `rm -rf`,
`git reset --hard`, `migration:revert`).

## Conventions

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
