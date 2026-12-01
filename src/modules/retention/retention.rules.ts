/**
 * POPIA retention (s14: keep personal information no longer than its purpose
 * needs) as pure decisions, so the periods and the exceptions are tested in
 * one place and the job only gathers facts and applies the answer.
 *
 * What goes when:
 *   - care notes (special personal information) a short while after the last
 *     stay: the kitchen needed the allergy for the stay, not for ever;
 *   - the identity document a little later, once disputes about the stay have
 *     had time to surface;
 *   - the whole profile after years without a stay (sooner for someone who
 *     only ever enquired), keeping the bookings and their money but no name.
 * Nothing is removed from a guest who is here or due, and a profile with an
 * open folio is not erased: the money owed is a legitimate interest, and the
 * folio would lose the name it is owed by.
 */

export interface RetentionPolicy {
  /** Days after the last stay ends that care notes are kept. */
  careNotesDays: number;
  /** Days after the last stay ends that the identity document is kept. */
  identityDays: number;
  /** Days without activity after which a guest who stayed is erased. */
  guestDays: number;
  /** Days without activity after which a profile that never stayed is erased. */
  enquiryDays: number;
  /** Hours a sign-in code is kept, used or not. */
  otpHours: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = {
  careNotesDays: 30,
  identityDays: 90,
  // Five years and a day: the bookings sit beside invoices the VAT Act keeps
  // for five years, and a returning guest within that window is recognised.
  guestDays: 1827,
  enquiryDays: 365,
  otpHours: 24,
};

/** A setting below these is a typo, not a policy: it would wipe live data. */
export const RETENTION_FLOORS: RetentionPolicy = {
  careNotesDays: 1,
  identityDays: 1,
  guestDays: 365,
  enquiryDays: 30,
  otpHours: 1,
};

const ENV: Record<keyof RetentionPolicy, string> = {
  careNotesDays: 'RETENTION_CARE_NOTES_DAYS',
  identityDays: 'RETENTION_IDENTITY_DAYS',
  guestDays: 'RETENTION_GUEST_DAYS',
  enquiryDays: 'RETENTION_ENQUIRY_DAYS',
  otpHours: 'RETENTION_OTP_HOURS',
};

export function retentionPolicyFromEnv(env: Record<string, string | undefined>): { policy: RetentionPolicy; warnings: string[] } {
  const policy = { ...DEFAULT_RETENTION };
  const warnings: string[] = [];
  for (const key of Object.keys(ENV) as Array<keyof RetentionPolicy>) {
    const raw = env[ENV[key]]?.trim();
    if (!raw) continue;
    const n = Number(raw);
    if (!Number.isInteger(n)) {
      warnings.push(`${ENV[key]}=${raw} is not a whole number; using ${policy[key]}`);
      continue;
    }
    if (n < RETENTION_FLOORS[key]) {
      warnings.push(`${ENV[key]}=${n} is below the floor of ${RETENTION_FLOORS[key]}; using ${RETENTION_FLOORS[key]}`);
      policy[key] = RETENTION_FLOORS[key];
      continue;
    }
    policy[key] = n;
  }
  return { policy, warnings };
}

export interface GuestFacts {
  erased: boolean;
  hasCareNotes: boolean;
  hasIdentity: boolean;
  /** Ever checked in. */
  stayed: boolean;
  /** Check-out date (YYYY-MM-DD) of the last stay the guest was actually here for. */
  lastStayEnd: string | null;
  /** Latest of: profile created, any booking's check-out or creation, any message. YYYY-MM-DD. */
  lastActivity: string;
  /** A booking that is provisional, confirmed or in house, or an enquiry not yet past. */
  liveStay: boolean;
  /** A folio that is not settled and has postings on it. */
  openFolio: boolean;
}

export type RetentionAction = 'drop_care_notes' | 'drop_identity' | 'erase';

/** Whole days from a to b, both YYYY-MM-DD. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function retentionActions(g: GuestFacts, today: string, p: RetentionPolicy): RetentionAction[] {
  if (g.erased || g.liveStay) return [];
  const idle = daysBetween(g.lastActivity, today);
  if (!g.openFolio && idle >= (g.stayed ? p.guestDays : p.enquiryDays)) return ['erase'];
  // A guest who never stayed has no stay to measure from; their last contact stands in.
  const since = daysBetween(g.lastStayEnd ?? g.lastActivity, today);
  const out: RetentionAction[] = [];
  if (g.hasCareNotes && since >= p.careNotesDays) out.push('drop_care_notes');
  if (g.hasIdentity && since >= p.identityDays) out.push('drop_identity');
  return out;
}

/** Why an erasure asked for by a guest cannot happen yet, or null. */
export function erasureProblem(g: Pick<GuestFacts, 'erased' | 'liveStay' | 'openFolio'>): string | null {
  if (g.erased) return 'This guest\'s personal information has already been erased.';
  if (g.liveStay) return 'The guest has a stay that is provisional, confirmed or in progress. Cancel it or check them out first.';
  if (g.openFolio) return 'A folio for this guest is still open. Settle it first, so the invoice is issued to their name.';
  return null;
}

/** What an erased profile and its bookings are called from then on. */
export const ERASED_NAME = 'Erased guest';

export const ERASURE_NOTE = 'Guest\'s personal information erased (POPIA).';
