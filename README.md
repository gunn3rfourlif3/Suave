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
Next.js 14 App Router with Tailwind (`web/`).

## Run locally

Requires Node 20+ and Docker Desktop.

```powershell
copy .env.example .env      # then set JWT_SECRET and PII_ENCRYPTION_KEY
npm install
docker compose up -d        # Postgres :5434, Redis :6381 (Suave's own stack)
npm run migration:run
npm run seed                # demo property and guests: never in production
npm run start:dev           # API on http://localhost:3100/api/health
```

Then the web app, in a second window:

```powershell
cd web
copy .env.example .env.local
npm install
npm run dev                 # http://localhost:3101, sign in as owner@demo.test
```

Sign-in is passwordless: with `OTP_CHANNELS=console` the code prints to the API
window. `localhost` renders as Kloof House (`NEXT_PUBLIC_VENDOR_SLUG`).

## Checks

```powershell
npx tsc --noEmit -p tsconfig.build.json   # API typecheck
cd web; npx tsc --noEmit; cd ..           # web typecheck
npx jest                                  # tests; DB-backed specs skip without Postgres
npx eslint "{src,test}/**/*.ts"           # lint (correctness only)
```

CI (`.github/workflows/ci.yml`) runs all of this against real Postgres and
Redis, plus the web build and the Docker images.

## Production

- `docs/DEPLOY.md`: server, DNS, configuration, first start, onboarding a
  property (`node dist/cli/onboard.js`), backups, updates.
- `docs/GO_LIVE_CHECKLIST.md`: everything to settle before the first real guest.
- `docs/KNOWN_GAPS.md`: what v1 does not do yet, and what is not yet proven.
