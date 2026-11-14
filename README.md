# Suave

Property management for upmarket, owner-operated boutique hotels, villas and
short-term rentals: rooms, rates, reservations, folios, housekeeping, guest
messaging, a branded direct-booking site and iCal sync. South Africa first
(ZAR, VAT 15%).

Built on the platform core of Locare (PMS0.3); see `PLATFORM_SYNC.md` for what
was copied and from which commit. Working notes and rules: `CLAUDE.md`. Build
progress: `docs/BUILD_PLAN.md`.

## Stack

NestJS 11 · TypeORM · PostgreSQL with row-level security · Redis and BullMQ ·
Next.js 14 App Router with Tailwind (`web/`, from Day 3).

## Run locally

Requires Node 20+ and Docker Desktop.

```powershell
copy .env.example .env      # then set JWT_SECRET and PII_ENCRYPTION_KEY
npm install
docker compose up -d        # Postgres :5434, Redis :6381 (Suave's own stack)
npm run migration:run       # from Day 2
npm run seed                # from Day 2
npm run start:dev           # API on http://localhost:3100/api/health
```

Sign-in is passwordless: with `OTP_CHANNELS=console` the code prints to the API
window.

## Checks

```powershell
npx tsc --noEmit -p tsconfig.build.json   # API typecheck
npx jest                                  # tests; DB-backed specs skip without Postgres
```
