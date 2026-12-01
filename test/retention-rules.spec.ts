import {
  DEFAULT_RETENTION, GuestFacts, RETENTION_FLOORS, daysBetween, erasureProblem, retentionActions, retentionPolicyFromEnv,
} from '../src/modules/retention/retention.rules';

const today = '2026-11-30';
const base: GuestFacts = {
  erased: false, hasCareNotes: false, hasIdentity: false, stayed: true,
  lastStayEnd: '2026-11-01', lastActivity: '2026-11-01', liveStay: false, openFolio: false,
};
const g = (over: Partial<GuestFacts>): GuestFacts => ({ ...base, ...over });

describe('retention policy from the environment', () => {
  it('uses the defaults when nothing is set', () => {
    expect(retentionPolicyFromEnv({})).toEqual({ policy: DEFAULT_RETENTION, warnings: [] });
  });

  it('takes whole numbers at or above the floor', () => {
    const { policy, warnings } = retentionPolicyFromEnv({ RETENTION_CARE_NOTES_DAYS: '14', RETENTION_GUEST_DAYS: '3650' });
    expect(policy.careNotesDays).toBe(14);
    expect(policy.guestDays).toBe(3650);
    expect(warnings).toEqual([]);
  });

  it('raises a value below the floor to the floor, and says so', () => {
    const { policy, warnings } = retentionPolicyFromEnv({ RETENTION_GUEST_DAYS: '0' });
    expect(policy.guestDays).toBe(RETENTION_FLOORS.guestDays);
    expect(warnings[0]).toMatch(/below the floor/);
  });

  it('ignores a value that is not a whole number', () => {
    const { policy, warnings } = retentionPolicyFromEnv({ RETENTION_IDENTITY_DAYS: '30d' });
    expect(policy.identityDays).toBe(DEFAULT_RETENTION.identityDays);
    expect(warnings[0]).toMatch(/not a whole number/);
  });

  it('keeps guests longer than the five years VAT records are kept', () => {
    expect(DEFAULT_RETENTION.guestDays).toBeGreaterThan(5 * 365);
  });
});

describe('retentionActions', () => {
  const p = DEFAULT_RETENTION;

  it('counts days across a month and a leap day', () => {
    expect(daysBetween('2026-11-01', '2026-11-30')).toBe(29);
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2);
  });

  it('leaves a recent guest alone', () => {
    expect(retentionActions(g({ hasCareNotes: true, hasIdentity: true, lastStayEnd: '2026-11-20', lastActivity: '2026-11-20' }), today, p)).toEqual([]);
  });

  it('drops care notes after their period, before the identity document', () => {
    expect(retentionActions(g({ hasCareNotes: true, hasIdentity: true, lastStayEnd: '2026-10-31', lastActivity: '2026-10-31' }), today, p))
      .toEqual(['drop_care_notes']);
  });

  it('drops both once the identity period has passed too', () => {
    expect(retentionActions(g({ hasCareNotes: true, hasIdentity: true, lastStayEnd: '2026-08-01', lastActivity: '2026-08-01' }), today, p))
      .toEqual(['drop_care_notes', 'drop_identity']);
  });

  it('asks for nothing when there is nothing to drop', () => {
    expect(retentionActions(g({ lastStayEnd: '2026-01-01', lastActivity: '2026-01-01' }), today, p)).toEqual([]);
  });

  it('touches nothing while a stay is live, however old the last one', () => {
    expect(retentionActions(g({ hasCareNotes: true, hasIdentity: true, lastStayEnd: '2019-01-01', lastActivity: '2019-01-01', liveStay: true }), today, p))
      .toEqual([]);
  });

  it('erases a guest after the guest period without activity', () => {
    expect(retentionActions(g({ hasIdentity: true, lastStayEnd: '2021-11-01', lastActivity: '2021-11-01' }), today, p)).toEqual(['erase']);
  });

  it('measures erasure from the last activity, not the last stay', () => {
    // Stayed six years ago, but wrote last month: still a relationship.
    expect(retentionActions(g({ lastStayEnd: '2020-06-01', lastActivity: '2026-10-15' }), today, p)).toEqual([]);
  });

  it('erases someone who only enquired after the shorter period', () => {
    expect(retentionActions(g({ stayed: false, lastStayEnd: null, lastActivity: '2025-11-01' }), today, p)).toEqual(['erase']);
    expect(retentionActions(g({ stayed: false, lastStayEnd: null, lastActivity: '2026-06-01' }), today, p)).toEqual([]);
  });

  it('does not erase while a folio is open, but still drops what it may', () => {
    expect(retentionActions(g({ hasCareNotes: true, hasIdentity: true, lastStayEnd: '2020-01-01', lastActivity: '2020-01-01', openFolio: true }), today, p))
      .toEqual(['drop_care_notes', 'drop_identity']);
  });

  it('never acts on an erased profile', () => {
    expect(retentionActions(g({ erased: true, lastStayEnd: '2010-01-01', lastActivity: '2010-01-01' }), today, p)).toEqual([]);
  });
});

describe('erasureProblem', () => {
  it('allows erasing a past guest with nothing open', () => {
    expect(erasureProblem({ erased: false, liveStay: false, openFolio: false })).toBeNull();
  });
  it('refuses while a stay is live, an account is open, or it is already done', () => {
    expect(erasureProblem({ erased: false, liveStay: true, openFolio: false })).toMatch(/stay/);
    expect(erasureProblem({ erased: false, liveStay: false, openFolio: true })).toMatch(/folio/);
    expect(erasureProblem({ erased: true, liveStay: false, openFolio: false })).toMatch(/already/);
  });
});
