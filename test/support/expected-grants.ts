/**
 * What suave_app may do to each table, and nothing more. The single list the
 * grants check holds both the migrations (test/migrations-rls.spec.ts, no
 * database needed) and a live database (test/rls-isolation.spec.ts) to.
 *
 * Adding a table means adding it here, deliberately: a table that is missing
 * fails both specs, and so does a grant wider than the one written down.
 * Append-only tables (ledger, postings, events, invoices, consents) have no
 * UPDATE or DELETE; records that are cancelled rather than removed have no
 * DELETE.
 */
export type Privilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

const SIUD: Privilege[] = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
const SIU: Privilege[] = ['SELECT', 'INSERT', 'UPDATE'];
const SI: Privilege[] = ['SELECT', 'INSERT'];

export const EXPECTED_GRANTS: Record<string, Privilege[]> = {
  // platform and identity
  vendors: ['SELECT', 'UPDATE'],
  users: SIU,
  otp_challenges: SIU,
  memberships: SIUD,
  platform_admins: [],
  impersonation_events: SIU,
  api_keys: SIUD,
  // books
  accounts: SIUD,
  ledger_entries: SI,
  // property
  properties: SIUD,
  room_types: SIUD,
  rooms: SIUD,
  cancellation_policies: SIUD,
  rate_plans: SIUD,
  seasons: SIUD,
  rate_prices: SIUD,
  // stays and guests
  reservations: SIU,
  reservation_events: SI,
  guests: SIU,
  guest_occasions: SIUD,
  guest_consents: SI,
  // money
  folios: SIU,
  folio_postings: SI,
  payments: SIU,
  payment_events: SI,
  invoice_sequences: SIU,
  invoices: SI,
  document_deliveries: SI,
  // operations
  room_status_events: SI,
  housekeeping_tasks: SIU,
  maintenance_tickets: SIU,
  message_templates: SIU,
  conversations: SIU,
  // A message's words are fixed: UPDATE only on these delivery columns.
  messages: SI,
  booking_sites: SIU,
  ical_feeds: SIU,
  ical_events: SIU,
};

export const EXPECTED_COLUMN_UPDATES: Record<string, string[]> = {
  messages: ['attempts', 'channel', 'error', 'provider_ref', 'recipient', 'sent_at', 'status'],
};

/** Not vendor-scoped, by design: reached by auth code or SECURITY DEFINER functions only. */
export const PLATFORM_TABLES = ['users', 'otp_challenges', 'platform_admins', 'impersonation_events'];

/** TypeORM's own bookkeeping; suave_app never touches it. */
export const IGNORED_TABLES = ['migrations', 'typeorm_metadata'];
