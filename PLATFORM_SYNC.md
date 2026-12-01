# Platform sync with Locare (PMS0.3)

Suave's platform core was copied from Locare. This file records every copied
file and the PMS0.3 commit it came from, so a fix in either repo can be carried
to the other deliberately rather than by memory.

- **same**: byte-identical to PMS0.3 at that commit. A later PMS0.3 fix can be
  copied over directly.
- **adapted**: changed for Suave (renames, hospitality roles, no partners or
  leases). Merge PMS0.3 fixes by hand.

To see what changed upstream since the copy:
`git -C <PMS0.3> diff 16745bf -- <path>`

## Copied 2026-11-14 from PMS0.3 @ `16745bf`

| File | Status | Notes |
|---|---|---|
| `src/app.module.ts` | adapted | Only the copied modules |
| `src/common/base.entity.ts` | same |  |
| `src/common/config/validate-env.ts` | adapted | No deployment profile; Peach webhook secret instead of Stitch |
| `src/common/database/data-source.ts` | adapted | suave DB on 5434, suave_app role |
| `src/common/database/database.module.ts` | adapted | suave DB on 5434, suave_app role |
| `src/common/database/entities.ts` | adapted | Identity and api-keys entities only |
| `src/common/email/email-brand.ts` | same |  |
| `src/common/email/email-mark.ts` | same |  |
| `src/common/email/email.ts` | adapted | Seal in Cypress palette; square, flat, no gradients |
| `src/common/observability/all-exceptions.filter.ts` | same |  |
| `src/common/observability/error-reporter.ts` | adapted | Day 16: posts to the DSN's envelope endpoint when `@sentry/node` is absent; `flush()`; `job` tag |
| `src/common/observability/health.controller.ts` | same |  |
| `src/common/observability/logging.interceptor.ts` | same |  |
| `src/common/observability/observability.module.ts` | same |  |
| `src/common/observability/scrub.ts` | adapted | Day 16: guest keys (care notes, notes, message body, identity) redacted by name |
| `src/common/observability/security-headers.middleware.ts` | same |  |
| `src/common/phone/e164.ts` | same |  |
| `src/common/queue/queue.constants.ts` | adapted | Suave queues (reservations, ledger, retention) |
| `src/common/queue/queue.module.ts` | same |  |
| `src/common/security/pii-crypto.ts` | adapted | Key-derivation salt suave.pii.v1 (fresh data, not interchangeable with Locare) |
| `src/common/tenancy/rls.interceptor.ts` | same |  |
| `src/common/tenancy/tenancy.module.ts` | same |  |
| `src/common/tenancy/tenant-context.service.ts` | same |  |
| `src/common/tenancy/tenant-context.ts` | same |  |
| `src/common/tenancy/tenant-runner.service.ts` | same |  |
| `src/common/tenancy/tenant.middleware.ts` | same |  |
| `src/common/webhooks/signature.ts` | same |  |
| `src/common/webhooks/webhook-signature.guard.ts` | same |  |
| `src/main.ts` | adapted | Port 3100, log name |
| `src/modules/api-keys/api-key.entity.ts` | same |  |
| `src/modules/api-keys/api-key.guard.ts` | same |  |
| `src/modules/api-keys/api-key.util.ts` | adapted | Key prefix suave_ |
| `src/modules/api-keys/api-keys.controller.ts` | same |  |
| `src/modules/api-keys/api-keys.module.ts` | adapted | No reporting dependency; /v1/whoami placeholder |
| `src/modules/api-keys/api-keys.service.ts` | same |  |
| `src/modules/api-keys/external-api.controller.ts` | adapted | No reporting dependency; /v1/whoami placeholder |
| `src/modules/auth/admin-impersonation.controller.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/admin-operators.controller.ts` | adapted | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/auth.controller.ts` | adapted | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/auth.dto.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/auth.module.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/auth.service.ts` | adapted | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/current-tenant.decorator.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/google-link.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/google-oauth.service.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/jwt-auth.guard.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/jwt-payload.interface.ts` | adapted | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/jwt.strategy.ts` | adapted | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/otp.util.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/platform-admin-rules.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/roles.decorator.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/roles.guard.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/auth/session-store.service.ts` | same | No partners, no lease-pending gate, no deployment profile; impersonation role manager |
| `src/modules/branding/branding.controller.ts` | adapted | Day 16: 600/min throttle (asked on every page render) |
| `src/modules/branding/branding.module.ts` | same |  |
| `src/modules/branding/branding.service.ts` | same |  |
| `src/modules/branding/branding.types.ts` | adapted | Default theme is Suave's |
| `src/modules/branding/email-mark.controller.ts` | same |  |
| `src/modules/branding/settings.controller.ts` | adapted | Role manager |
| `src/modules/hosts/admin-domains.controller.ts` | adapted | Platform labels app/api/book/www; PLATFORM_DOMAIN default suave.test |
| `src/modules/hosts/custom-domain.ts` | adapted | Platform labels app/api/book/www; PLATFORM_DOMAIN default suave.test |
| `src/modules/hosts/host-name.ts` | adapted | Platform labels app/api/book/www; PLATFORM_DOMAIN default suave.test |
| `src/modules/hosts/hosts.controller.ts` | same | Platform labels app/api/book/www; PLATFORM_DOMAIN default suave.test |
| `src/modules/hosts/hosts.module.ts` | same | Platform labels app/api/book/www; PLATFORM_DOMAIN default suave.test |
| `src/modules/hosts/hosts.service.ts` | adapted | Platform labels app/api/book/www; PLATFORM_DOMAIN default suave.test |
| `src/modules/identity/identity.controller.ts` | same | Staff roles; hospitality vendor types; ensureStaffUser |
| `src/modules/identity/identity.module.ts` | same | Staff roles; hospitality vendor types; ensureStaffUser |
| `src/modules/identity/identity.service.ts` | adapted | Staff roles; hospitality vendor types; ensureStaffUser |
| `src/modules/identity/membership.entity.ts` | adapted | Staff roles; hospitality vendor types; ensureStaffUser |
| `src/modules/identity/otp-challenge.entity.ts` | same | Staff roles; hospitality vendor types; ensureStaffUser |
| `src/modules/identity/user.entity.ts` | same | Staff roles; hospitality vendor types; ensureStaffUser |
| `src/modules/identity/vendor.entity.ts` | adapted | Staff roles; hospitality vendor types; ensureStaffUser |
| `src/modules/me/me.controller.ts` | adapted | Profile only |
| `src/modules/me/me.module.ts` | same | Profile only |
| `src/modules/me/me.service.ts` | adapted | Profile only |
| `src/modules/media/media.controller.ts` | adapted | Role manager |
| `src/modules/media/media.module.ts` | same |  |
| `src/modules/media/media.service.ts` | adapted | Day 16: links built with `publicApiUrl`, so they carry `/api` |
| `src/providers/notification/cascade.ts` | same | Default sender, bucket and port |
| `src/providers/notification/console.providers.ts` | same | Default sender, bucket and port |
| `src/providers/notification/http.providers.ts` | adapted | Default sender, bucket and port |
| `src/providers/notification/notification-provider.interface.ts` | same | Default sender, bucket and port |
| `src/providers/notification/notification-providers.module.ts` | same | Default sender, bucket and port |
| `src/providers/storage/local.provider.ts` | adapted | Default sender, bucket and port |
| `src/providers/storage/s3.provider.ts` | adapted | Default sender, bucket and port |
| `src/providers/storage/storage-provider.interface.ts` | same | Default sender, bucket and port |
| `src/providers/storage/storage.module.ts` | same | Default sender, bucket and port |
| `Dockerfile` | adapted | Port 3100; Day 16: runs as `node`, owns /data/media |
| `.dockerignore` | adapted | web/ instead of web-admin and mobile apps |
| `tsconfig.json` | same |  |
| `tsconfig.build.json` | adapted | web/ instead of web-admin and mobile apps |
| `tsconfig.ci.json` | same |  |
| `jest.config.js` | same |  |
| `nest-cli.json` | same |  |
| `test/global-setup.js` | adapted | Port 5434 |

## Derived from PMS0.3 but rewritten

`package.json` (dependencies trimmed to what the copied code uses, plus
`dotenv`, which PMS0.3 only had transitively), `docker-compose.yml`,
`.env.example`, `.gitignore`.

## Not copied (deliberately)

PMS0.3's 57 migrations (Suave starts from one clean initial migration on Day 2)
and every module not listed above. From `src/common/config`:
`deployment-profile.ts`, `capability.guard.ts`, `deployment.controller.ts`
(Locare's on-site demo gating) and `pay-to.ts` (Locare's own subscription
banking). From `src/common`: `lead-sources.ts`, `database/invoice-outstanding.ts`.

PMS0.3 has no eslint or prettier config file (only the dependencies and
scripts), so `.eslintrc.js` and `.prettierrc` are Suave's own.

## Specs copied 2026-11-14 from PMS0.3 @ `16745bf`

All adapted only for names and fixtures (Locare domains and agencies replaced by
`suave.test`, Kloof House and Olive Villa; `pms_` key prefix; Seal in Cypress
email colours; `book` instead of the tenant, landlord and rentals host labels).

`test/global-setup.js`, `test/all-exceptions-filter.spec.ts`,
`test/api-key.spec.ts`, `test/cascade.spec.ts`, `test/custom-domain.spec.ts`,
`test/e164.spec.ts`, `test/email-brand.spec.ts`, `test/google-link.spec.ts`,
`test/otp.spec.ts`, `test/otp-lockout.spec.ts`, `test/pii-crypto.spec.ts`,
`test/platform-admin-rules.spec.ts`, `test/scrub.spec.ts`,
`test/session-revocation.spec.ts`, `test/signature.spec.ts`,
`test/tls-host.spec.ts`.

## Day 2 (2026-11-15 plan day, done 2026-11-14) from PMS0.3 @ `16745bf`

- `test/auth-refresh.spec.ts` — adapted: partner case removed (Suave has no
  partners), plain-session and legacy-token cases added.
- `src/common/database/migrations/1763100000000-InitialSchema.ts` — written
  fresh, consolidating the platform parts of PMS0.3's Init, BillingAndAccounts
  (accounts only), RlsNullSafe, ApiKeys, Branding (public_branding),
  MembershipStatus, UserGoogleSub, Impersonation, AgencyOnboardingAccess
  (platform_agency), TlsHostAllowlist, SetCustomDomain, PlatformAdmins and
  AdminGrantConflicts. Differences: ledger in bigint cents with a one-side check,
  append-only by raising trigger (not rules), deferred balance check, quoted
  camelCase on platform_agencies, no partner joins, role created in-migration.
- `scripts/seed.ts` — new; only the idempotent-upsert pattern follows PMS0.3.

## Debug pass 2026-11-14 — changes to copied files (now **adapted**)

- `src/common/base.entity.ts`, `src/modules/identity/{user,vendor,otp-challenge}.entity.ts`:
  date columns declared `timestamptz`, matching the migration. Upstream has the
  same drift (entities say `timestamp`, the database has `timestamptz`), which
  `typeorm schema:log` shows as drop-and-recreate of every created_at — worth
  carrying back to PMS0.3.
- `src/common/email/email.ts`: two unused variables removed (lint).
- `src/modules/hosts/custom-domain.ts`: `let` → `const` (lint).

**For PMS0.3 (not changed here; PMS0.3 is read-only):** its `ledger_entries.account_id`
has no foreign key at all, so a line can reference another agency's account,
or none. Suave's fix is `1763200000000-LedgerAccountSameVendor.ts`.

## Day 3 (2026-11-16 plan day, done 2026-11-15) from PMS0.3 @ `ad6225d`

All **adapted**; the web app is otherwise new.

| File | From PMS0.3 | Notes |
|---|---|---|
| `web/lib/brand-shared.ts` | `web-admin/lib/brand-shared.ts` | Suave labels (app/api/book/www), public-suffix guard and `<slug>.<platform>` slugs to match the API host parser; Seal in Cypress default; no Locare brand |
| `web/lib/branding.ts` | `web-admin/lib/branding.ts` | No dark theme or deployment profile; Jost/Cormorant stacks; https-only web font |
| `web/components/brand-provider.tsx` | `web-admin/components/brand-provider.tsx` | Server brand is the initial state; fetch only refreshes it |
| `web/components/session-keeper.tsx` | `web-admin/components/idle-timeout.tsx` | Same timing rules; bottom bar instead of a modal |
| `web/app/api/icon/route.ts` | `web-admin/app/api/icon/route.ts` | Seal on Suave hosts; square tile otherwise; hex-only colours |
| `web/lib/api.ts` | `web-admin/lib/api.ts` | Auth calls only; storage wrapped for private mode |
| `web/app/login/page.tsx` | `web-admin/app/login/page.tsx` | OTP and device resume only; no Google, no lease-signing branch |
| `web/next.config.js`, `web/tsconfig.json`, `web/postcss.config.js` | same paths | No i18n/shared dir |

New: `web/lib/brand-server.ts` (server-side theme fetch by Host; PMS0.3 has no
equivalent and renders a generic brand until the client fetch lands, which may
be worth carrying back).


## Copied 2026-11-20 from PMS0.3 @ `49937fb` (Day 10, payments)

| File | From PMS0.3 | Status | Notes |
|---|---|---|---|
| `src/providers/payment/payment-provider.interface.ts` | same path | adapted | Integer cents, not rands; adds authorise, capture, void, refund, checkout result and webhook verification; no payouts (Phase 2). The idea of `refund-provider.interface.ts` (refund as a capability) is folded in: Suave has one card gateway and it refunds |
| `src/providers/payment/peach.provider.ts` | same path | adapted | Rewritten around COPYandPAY checkouts (DB/PA) and server-to-server CP/RV/RF; sandbox-only unless `PEACH_MODE=live` in production; PMS0.3's version is a checkout-only stub |
| `src/providers/payment/payment.module.ts` | same path | adapted | Peach or dev only; refuses dev in production and Peach without credentials |

New, no PMS0.3 equivalent: `src/providers/payment/peach-protocol.ts` (amounts,
ACI result codes, AES-256-GCM webhook decryption, live-host guard),
`src/providers/payment/dev.provider.ts`. PMS0.3 has no Peach webhook
decryption yet; `peach-protocol.ts` may be worth carrying back if Locare ever
switches its collection rail to Peach.

## Day 16 (2026-11-29 plan day, done 2026-11-30 to 12-01) from PMS0.3 @ `3e98ede`

All **adapted**. Changes to files copied earlier are noted in the tables above.

| File | From PMS0.3 | Notes |
|---|---|---|
| `deploy/compose.prod.yml` | `deploy/compose.prod.yml` | Suave services only (caddy, postgres, redis, migrate, api, web); a one-shot `migrate` as the owner role before api starts; api as `suave_app` with `TRUST_PROXY`; Peach, retention and Sentry settings; no demo stack, mobile or marketing apps |
| `deploy/Caddyfile` | `deploy/Caddyfile` | app./api./bare-domain blocks for `{$PLATFORM_DOMAIN}`; one on-demand-TLS catch-all for property subdomains, book. hosts and own domains, asked of `/api/public/tls-check`; HSTS and nosniff; no Locare or demo hosts |
| `deploy/backup.sh` | `deploy/backup.sh` | Custom-format `pg_dump` plus a media tar, umask 077, written to a `.part` then moved, optional gpg and rclone off-box copy |
| `deploy/restore-test.sh` | `deploy/restore-test.sh` | `pg_restore` into a throwaway database; checks forced RLS, suave_app grants, SECURITY DEFINER count, the reservation EXCLUDE and the ledger in Suave's `*_cents` columns |
| `web/Dockerfile` | `web-admin/Dockerfile` | Context is `web/` (no shared dir); relative `/api`; `HOSTNAME=0.0.0.0`; runs as a non-root user |
| `.github/workflows/ci.yml` | `.github/workflows/ci.yml` | Postgres and Redis services, so DB specs run; migrate, seed twice, full jest; lint blocking; web build; Docker image builds, compose and Caddyfile validation |

**For PMS0.3 (not changed here):** its API sets no `trust proxy`, so behind
Caddy every client shares one rate-limit bucket (the OTP limit of 5 a minute is
then 5 a minute for everyone). Suave's fixes are in `src/common/config/trust-proxy.ts`
and `src/main.ts`.

