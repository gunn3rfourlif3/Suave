# Known gaps — release candidate, 1 December 2026

What Suave v1 does not do, does not do yet, or has not been proven to do.
Collected from the build log (`BUILD_PLAN.md`); each line says where it came
from. Items that block going live are also on `GO_LIVE_CHECKLIST.md`.

## 1. Not yet proven (verify before go-live)

The builds ran in a VM with no Postgres, Redis, Docker or browser. What ran
there: full-project and web typecheck, lint, the API compile, and all 47
database-free test suites (623 tests). What did not:

| Gap | Since | How it gets proven |
|---|---|---|
| Database specs for Days 9–16 have never run (ledger, payments, checkout, housekeeping, messaging, booking, iCal, RLS isolation on every table). Days 2, 4–8 ran on Vernon's machine. | Day 9 | First CI run on GitHub (Postgres and Redis services), or locally: `docker compose up -d; npm run migration:run; npm run seed; npx jest` |
| The 13 HTTP e2e specs: they cannot load the Windows `sharp` binary in a Linux VM. | Day 9 | CI (Linux install) or Vernon's machine |
| `next build` last passed on Day 13's code; Days 14–16 pages (booking site, channels, reports, guest privacy) are checked only by `tsc`. | Day 14 | CI `web` job |
| Docker images, `compose.prod.yml` and the Caddyfile have never been built or started. | Day 16 | CI `images` job, then a staging VPS |
| Most screens have never been walked through in a browser (only sign-in and Today, Day 3). | Day 4 | A full walkthrough on staging with the demo seed: every role, phone and desktop |
| The Peach provider has only met the dev gateway and unit tests, never Peach's sandbox. | Day 10 | Sandbox payments end to end: deposit, guarantee, capture, release, refund, webhook |
| No real Airbnb or Booking.com calendar has been fetched. | Day 15 | Link one test listing each way on staging |
| No load or concurrency test beyond the double-booking race spec. | — | Optional for a single pilot property |

## 2. Decisions still open

| Question | Current behaviour | Raised |
|---|---|---|
| VAT on deposits: SA time of supply is the earlier of invoice or payment. | VAT is declared when a night is charged, not when a deposit arrives. | Day 9 |
| Tourism levy and VAT. | Levy shown outside VAT, no VAT on it. | Day 5, 11 |
| Full tax invoices above R5 000 need the recipient's address. | Asked only when invoiced to a company; guests' home addresses are not collected. | Day 11 |
| Retention periods. | Care notes 30 days and ID 90 days after the last stay; profiles erased after 5 years idle (1 year for enquiries); sign-in codes 24 h. Proposals for the Information Officer. | Day 16 |
| Should the bare `checked_out` status route be refused? | Accepted but settles nothing; the app uses checkout instead. | Day 11 |
| Airbnb "Not available" dates. | Imported as closed dates, so closing on Airbnb closes in Suave too. | Day 15 |
| Peach's return page. | Goes to the app host's `/pay/…/done`, even for a booking made on the property's own domain. | Day 14 |
| Pre-authorisation lifetime. | Assumed 7 days; Peach to confirm for lodging. | Day 10 |
| Head housekeeper. | Only owners and managers inspect rooms; a supervisor role can be added. | Day 12 |
| Message automations and failed transactions. | Sent inside the vendor's transaction; a rare failure after the gateway accepted could send twice. | Day 13 |

## 3. Not in v1 (by design or not built)

- **Onboarding and staff management have no screens.** Operators, owners
  and staff are added with `dist/cli/onboard.js` on the server (`DEPLOY.md`
  §5); staff cannot be removed or have roles changed in the app, and a role
  change needs a fresh sign-in. (Day 17)
- Owner statements and payouts; a full channel manager (Phase 2, by scope).
- Owner-operated properties only; no third-party owners. (scope)
- Guests have no accounts or app; they use links (payment, booking site).
- **Booking site has no photos**: media upload exists but nothing ties images
  to room types. Every rate plan on sale is offered online; there is no
  desk-only switch. (Day 14)
- Imported channel stays carry no party, contact or price (iCal has none), so
  ADR leaves them out and the desk fills them in. (Day 15)
- Guest replies reach the inbox only with an inbound mail relay and
  `INBOUND_EMAIL_ADDRESS`; WhatsApp outside 24 hours needs Meta-approved
  templates. (Day 13)
- Reopening a resolved maintenance ticket does not take its room out of order
  again. (Day 12)
- Erased guests' messages keep their rows with the text replaced; invoices
  keep the name (five-year VAT record). (Day 16)
- Rotating `PII_ENCRYPTION_KEY` needs a decrypt-and-re-encrypt migration that
  does not exist yet. (Day 1)
- Browser errors in the web app are not reported to the error tracker (API
  and jobs only). (Day 16)
- One VPS: no failover; Postgres and Redis are single instances. Backups and
  `restore-test.sh` are the recovery plan. (Day 16)

## 4. Technical debt

- **`next@14.2.35`** is the last 14.x and has unpatched advisories (image
  optimiser, rewrites, server actions; Suave uses the middleware rewrite).
  Upgrade to a supported major before or soon after go-live. (Day 3)
- The iCal fetcher checks resolved addresses but cannot pin the connection
  to them (DNS rebinding); an egress proxy in production would close it.
  (Day 15)
- `nest build` cannot clear `dist/` inside the shared Windows folder from the
  VM (deletion blocked); builds there go to a scratch folder. Not a problem on
  CI or the server. (Day 17)
- E2e specs need a `sharp` binary for the OS that runs them. (Day 9)
- An error tracker hosted abroad receives scrubbed events (no names,
  contacts, ID numbers or care notes by design); still choose an EU or local
  region and say so in the privacy policy. (Day 16)
