# Deploying Suave

One VPS, Docker Compose, Caddy in front. Everything here is in
`deploy/`; nothing is deployed by CI. Read `GO_LIVE_CHECKLIST.md` first: some
of what follows needs accounts only Vernon can open.

```
 guests, staff, OTAs, Peach ──443──▶ caddy ──/api/*──▶ api :3100 ──▶ postgres :5432 (suave, suave_app)
                                       └──────other──▶ web :3101      └─▶ redis :6379 (sessions, jobs, rate limits)
                                                        └─ server-side lookups ─▶ api (API_INTERNAL_BASE)
 migrate (one-shot, owner role) runs before api starts
```

Only Caddy publishes ports. Postgres and Redis are never reachable from
outside the Docker network.

## 1. The server

- Ubuntu 24.04 LTS, 2 vCPU / 4 GB RAM / 40 GB SSD is enough for a pilot.
  A South African data centre keeps guests' data in the country (POPIA s72
  then does not come into it) and latency low.
- Docker Engine with the Compose plugin; `gpg` and `rclone` if backups are
  encrypted and copied off the box (they should be).
- Firewall: 22 (from your address only), 80 and 443 (TCP and UDP). Nothing else.
- Unattended security upgrades on; SSH by key only, no root login.
- Clock on NTP (the night audit, holds and OTP expiry all depend on it).

## 2. DNS

With the platform domain `suave.co.za` (whatever is chosen) and the server's
IP:

| Record | Points to | Why |
|---|---|---|
| `A suave.co.za` | server IP | redirects to the app |
| `A www.suave.co.za` | server IP | same |
| `A app.suave.co.za` | server IP | the back office |
| `A api.suave.co.za` | server IP | OTA calendar links, payment webhooks |
| `A *.suave.co.za` | server IP | each property's `<slug>.suave.co.za` and `book.` hosts |

A property's own domain (e.g. `kloofhouse.co.za` for its booking site) is set
by the owner in the app (Properties → Booking site) and then pointed at the
same IP by the property: `A @` and `A www`. Caddy gets its certificate the
first time someone visits, after asking the API whether that name is allowed.

Mail DNS for `SMTP_FROM`'s domain: SPF including the SMTP provider, DKIM as
the provider gives it, and DMARC (`p=quarantine` once reports look clean),
aligned with the From domain. Without them OTP emails land in spam and
nobody can sign in.

## 3. Configuration

```bash
git clone https://github.com/gunn3rfourlif3/Suave.git /opt/suave && cd /opt/suave
git checkout <release tag>
cp deploy/.env.prod.example deploy/.env.prod && chmod 600 deploy/.env.prod
```

Fill in `deploy/.env.prod`. Generate secrets with `openssl rand -hex 48`
(`PII_ENCRYPTION_KEY`: `openssl rand -hex 32`). Keep a copy of
`PII_ENCRYPTION_KEY` **off the server** (a password manager): without it every
encrypted ID number and care note is unreadable, including in backups.

The API refuses to start in production with an insecure setting (dev JWT
secret, no PII key, the dev payment gateway, `APP_DATABASE_URL` not
`suave_app`, no CORS origins, OTPs to the console). Peach stays on
`PEACH_MODE=sandbox` and the sandbox host until the merchant account is live;
then set `PEACH_MODE=live`, `PEACH_BASE` to Peach's live host and the live
entity, token and webhook secret, and restart `api`.

## 4. First start

```bash
docker compose -f deploy/compose.prod.yml --env-file deploy/.env.prod up -d --build
docker compose -f deploy/compose.prod.yml --env-file deploy/.env.prod logs -f migrate api
```

`migrate` runs every migration as the owner role (it creates `suave_app` with
`SUAVE_APP_PASSWORD` the first time) and exits; `api` starts only if it
succeeded. Then check:

```bash
curl -fsS https://api.suave.co.za/api/health          # liveness
curl -fsS https://api.suave.co.za/api/health/ready    # database and Redis
curl -fsS "https://api.suave.co.za/api/public/tls-check?domain=app.suave.co.za"
```

Do **not** run `npm run seed` in production: it creates the demo property
and demo guests.

## 5. Bringing a property on

There is no sign-up screen in v1. Create the operator, its owner and staff
from the server:

```bash
docker compose -f deploy/compose.prod.yml --env-file deploy/.env.prod run --rm api \
  node dist/cli/onboard.js --name "Kloof House" --slug kloof-house \
  --owner anna@kloofhouse.co.za --owner-name "Anna Botha" \
  --staff desk@kloofhouse.co.za:front_desk --staff hk@kloofhouse.co.za:housekeeping
```

Add `--dry-run` first to see what it will do. Running it again adds staff and
changes nothing that exists. The owner then signs in at
`https://app.suave.co.za` (OTP by email) and adds, in order: the property
(legal name, VAT number, invoice prefix, levy, deposit and damage-hold
settings), room types and rooms, cancellation policies, rate plans, seasons
and prices, message templates, then the booking site and calendar feeds.

Platform administrators come from `PLATFORM_ADMIN_EMAILS` and are managed in
the app after that.

## 6. Outside services to point at Suave

| Service | Setting | Value |
|---|---|---|
| Peach Payments | webhook URL | `https://api.suave.co.za/api/webhooks/payments/peach` |
| Peach Payments | webhook secret | the same hex as `PEACH_WEBHOOK_SECRET` |
| Airbnb / Booking.com | import calendar | each room's export address from Channels (owner or manager) |
| Airbnb / Booking.com | export calendar | pasted into Channels → Add a calendar |
| Inbound mail relay (optional) | parse webhook | `https://api.suave.co.za/api/webhooks/messages/email`, signed with `MESSAGE_INBOUND_SECRET` |
| WhatsApp Cloud API (optional) | webhook | `https://api.suave.co.za/api/webhooks/messages/whatsapp`, verify token `WHATSAPP_VERIFY_TOKEN` |
| Error tracker | DSN | `SENTRY_DSN` (Sentry or GlitchTip; events are scrubbed before they leave) |

## 7. Backups

```bash
crontab -e
15 1 * * *  BACKUP_DIR=/var/backups/suave BACKUP_GPG_RECIPIENT=backups@… BACKUP_OFFSITE=b2:suave-backups /opt/suave/deploy/backup.sh >> /var/log/suave-backup.log 2>&1
```

Nightly custom-format database dump plus the media volume, 14 days kept
locally, encrypted and copied off the box when those variables are set. Once
a month, and after any change to `backup.sh`:

```bash
/opt/suave/deploy/restore-test.sh
```

It restores the newest dump into a throwaway database and checks tables, RLS,
grants, SECURITY DEFINER functions, the reservation overlap guard and that
the ledger balances. Record the date it passed.

Redis holds sessions and job schedules (persisted with AOF), not business
data; losing it signs everyone out and the schedulers re-register on boot.

## 8. Updating

```bash
cd /opt/suave && git fetch && git checkout <new tag>
deploy/backup.sh                       # a fresh backup before every migration
docker compose -f deploy/compose.prod.yml --env-file deploy/.env.prod up -d --build
docker compose -f deploy/compose.prod.yml --env-file deploy/.env.prod logs migrate
```

Migrations only move forward in production. If a release must be undone,
redeploy the previous tag only when its migrations are unchanged; otherwise
restore the pre-update backup (stop `api` first). Never run
`migration:revert` against production.

## 9. Watching it

- `GET /api/health/ready` from an outside uptime monitor every minute.
- The error tracker (`SENTRY_DSN`): request 5xx, job failures (night audit,
  card-hold release, message automations, calendar sync, retention), crashes.
- `docker compose … logs api --since 1h` for the rest; logs carry request
  ids, which the error responses show to the user.
- Certificates renew themselves; Caddy emails `ACME_EMAIL` if one cannot.
