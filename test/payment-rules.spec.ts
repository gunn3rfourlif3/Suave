import {
  AUTH_VALID_DAYS, captureProblem, folioKind, intentOf, isOpen, LINK_HOURS, linkExpiry, PaymentFigures, PURPOSES,
  refundableCents, refundProblem, shareOf, STATUSES, suggestedCents, takenCents, transitionProblem, voidProblem,
} from '../src/modules/payments/payment.rules';

const fig = (o: Partial<PaymentFigures>): PaymentFigures => ({ status: 'pending', amountCents: 100_000, capturedCents: 0, refundedCents: 0, ...o });
const roomy = { creditCents: 1_000_000, depositHeldCents: 1_000_000 };

describe('payment rules', () => {
  it('a deposit or balance is taken; a guarantee or damage hold is only reserved', () => {
    expect(intentOf('deposit')).toBe('sale');
    expect(intentOf('balance')).toBe('sale');
    expect(intentOf('guarantee')).toBe('authorization');
    expect(intentOf('damage_hold')).toBe('authorization');
  });

  it('money in and out reaches the folio as a payment, or as a deposit for a damage hold', () => {
    expect(folioKind('deposit', 'in')).toBe('payment');
    expect(folioKind('guarantee', 'in')).toBe('payment');
    expect(folioKind('balance', 'out')).toBe('refund');
    expect(folioKind('damage_hold', 'in')).toBe('deposit_held');
    expect(folioKind('damage_hold', 'out')).toBe('deposit_returned');
  });

  describe('status machine', () => {
    it('an open link can be paid, held, declined, expire or be cancelled', () => {
      for (const to of ['authorized', 'paid', 'failed', 'expired', 'cancelled'] as const) expect(transitionProblem('pending', to)).toBeNull();
    });
    it('a declined card can be tried again while the link lives', () => {
      expect(transitionProblem('failed', 'pending')).toBeNull();
      expect(transitionProblem('failed', 'paid')).toBeNull();
      expect(isOpen('failed')).toBe(true);
    });
    it('a hold is captured or released, nothing else', () => {
      expect(transitionProblem('authorized', 'captured')).toBeNull();
      expect(transitionProblem('authorized', 'voided')).toBeNull();
      expect(transitionProblem('authorized', 'paid')).not.toBeNull();
      expect(transitionProblem('authorized', 'cancelled')).not.toBeNull();
    });
    it('finished payments stay finished', () => {
      for (const from of ['paid', 'captured', 'voided', 'expired', 'cancelled'] as const) {
        for (const to of STATUSES) if (to !== from) expect(transitionProblem(from, to)).not.toBeNull();
      }
    });
  });

  describe('capture and release', () => {
    it('captures up to what is held, once', () => {
      const held = fig({ status: 'authorized', amountCents: 50_000 });
      expect(captureProblem(held, 50_000)).toBeNull();
      expect(captureProblem(held, 20_000)).toBeNull();
      expect(captureProblem(held, 50_001)).toMatch(/R500.00 is held/);
      expect(captureProblem(held, 0)).not.toBeNull();
      expect(captureProblem(fig({ status: 'captured', capturedCents: 1, amountCents: 50_000 }), 1)).not.toBeNull();
      expect(captureProblem(fig({ status: 'paid' }), 1)).not.toBeNull();
    });
    it('releases only an uncaptured hold', () => {
      expect(voidProblem(fig({ status: 'authorized' }))).toBeNull();
      expect(voidProblem(fig({ status: 'captured', capturedCents: 1 }))).not.toBeNull();
      expect(voidProblem(fig({ status: 'pending' }))).not.toBeNull();
    });
    it('what was taken is the sale, or what was captured of a hold; nothing for a hold alone', () => {
      expect(takenCents(fig({ status: 'paid' }))).toBe(100_000);
      expect(takenCents(fig({ status: 'captured', capturedCents: 30_000 }))).toBe(30_000);
      expect(takenCents(fig({ status: 'authorized' }))).toBe(0);
      expect(refundableCents(fig({ status: 'captured', capturedCents: 30_000, refundedCents: 10_000 }))).toBe(20_000);
    });
  });

  describe('refunds', () => {
    const paid = fig({ status: 'paid', amountCents: 100_000, refundedCents: 40_000 });
    it('never more than this card paid less what it has had back', () => {
      expect(refundProblem(paid, 60_000, roomy, 'deposit')).toBeNull();
      expect(refundProblem(paid, 60_001, roomy, 'deposit')).toMatch(/R600.00 of this payment/);
      expect(refundProblem(fig({ status: 'paid', refundedCents: 100_000 }), 1, roomy, 'deposit')).toMatch(/in full/);
    });
    it('never more than the folio has in credit: slept nights are earned', () => {
      expect(refundProblem(paid, 30_000, { creditCents: 20_000, depositHeldCents: 0 }, 'deposit')).toMatch(/R200.00 is in credit/);
      expect(refundProblem(paid, 1, { creditCents: 0, depositHeldCents: 0 }, 'balance')).toMatch(/Nothing is in credit/);
    });
    it('a damage hold refunds out of the deposit held, not the credit', () => {
      const dmg = fig({ status: 'captured', amountCents: 200_000, capturedCents: 200_000 });
      expect(refundProblem(dmg, 150_000, { creditCents: 0, depositHeldCents: 200_000 }, 'damage_hold')).toBeNull();
      expect(refundProblem(dmg, 150_000, { creditCents: 999_999, depositHeldCents: 100_000 }, 'damage_hold')).toMatch(/R1000.00 of deposit/);
    });
    it('nothing to refund on a hold, a link or a release', () => {
      for (const status of ['pending', 'authorized', 'voided', 'failed'] as const) {
        expect(refundProblem(fig({ status }), 1, roomy, 'deposit')).toMatch(/Only money that was taken/);
      }
    });
  });

  describe('amounts', () => {
    it('a share of the stay in basis points, to the cent', () => {
      expect(shareOf(1_234_567, 5000)).toBe(617_284); // 6 172,835 rounds half up
      expect(shareOf(100_000, 3333)).toBe(33_330);
      expect(shareOf(100_000, 0)).toBe(0);
      expect(shareOf(100_000, 20_000)).toBe(100_000); // never more than the stay
      expect(shareOf(0, 5000)).toBe(0);
    });
    it('suggests by purpose', () => {
      const i = { totalCents: 900_000, depositBps: 3000, damageHoldCents: 250_000, outstandingCents: 420_000 };
      expect(suggestedCents('deposit', i)).toBe(270_000);
      expect(suggestedCents('balance', i)).toBe(420_000);
      expect(suggestedCents('guarantee', i)).toBe(900_000);
      expect(suggestedCents('damage_hold', i)).toBe(250_000);
      expect(suggestedCents('balance', { ...i, outstandingCents: -5_000 })).toBe(0);
    });
    it('every purpose has a suggestion rule', () => {
      for (const p of PURPOSES) expect(typeof suggestedCents(p, { totalCents: 1, depositBps: 1, damageHoldCents: 1, outstandingCents: 1 })).toBe('number');
    });
  });

  it('a link lasts its hours, but never past a provisional booking lapsing', () => {
    const now = new Date('2026-11-20T08:00:00Z');
    expect(linkExpiry(now, null).toISOString()).toBe(new Date(now.getTime() + LINK_HOURS * 3_600_000).toISOString());
    const lapse = new Date('2026-11-21T08:00:00Z');
    expect(linkExpiry(now, lapse)).toEqual(lapse);
    expect(linkExpiry(now, new Date('2026-12-30T00:00:00Z')).getTime()).toBe(now.getTime() + LINK_HOURS * 3_600_000);
    expect(AUTH_VALID_DAYS).toBe(7);
  });
});
