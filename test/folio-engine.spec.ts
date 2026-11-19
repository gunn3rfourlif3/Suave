import {
  applyLines, balanceOf, EMPTY_STATE, FolioState, guestEffect, depositEffect, levyInside, Line, nightCharges, nightsDue,
  OriginalKind, PostingAmounts, postingLines, postingProblems, reverseLines, transaction,
} from '../src/modules/ledger/folio.engine';
import { summarise } from '../src/modules/ledger/folio.service';
import { CHART } from '../src/modules/ledger/chart';
import { vatInside } from '../src/modules/rates/quote.engine';

/**
 * Every folio balances: proven over thousands of random folios rather than a
 * handful of hand-picked ones, because the bugs that unbalance books live in
 * the sequences nobody thought to write down (a refund after a reversed night
 * after a deposit kept…).
 */

const sum = (ls: Line[], side: 'debit' | 'credit') => ls.reduce((s, l) => s + l[side], 0);
// Normalised so a negated zero compares equal to 0 (toBe uses Object.is).
const z = (n: number) => n + 0;
const net = (ls: Line[], account: keyof typeof CHART) => ls.filter((l) => l.account === account).reduce((s, l) => s + l.debit - l.credit, 0);

/** Small deterministic PRNG, so a failure reproduces. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

describe('posting lines', () => {
  const night: PostingAmounts = { kind: 'room_night', amountCents: 118_150, vatCents: 15_000, levyCents: 1_150 };

  it.each(['room_night', 'room_charge', 'extra', 'payment', 'refund', 'deposit_held', 'deposit_returned', 'deposit_forfeited', 'ota_commission'] as OriginalKind[])(
    '%s balances, and so does its reversal',
    (kind) => {
      const lines = postingLines({ ...night, kind, levyCents: kind === 'extra' || kind === 'deposit_forfeited' ? 0 : night.levyCents });
      expect(sum(lines, 'debit')).toBe(sum(lines, 'credit'));
      const back = reverseLines(lines);
      expect(sum(back, 'debit')).toBe(sum(back, 'credit'));
      expect(applyLines(applyLines(EMPTY_STATE, lines), back)).toEqual(EMPTY_STATE);
    },
  );

  it('a night is income, VAT and levy, owed by the guest', () => {
    const l = postingLines(night);
    expect(net(l, 'guestLedger')).toBe(118_150);
    expect(net(l, 'accommodationIncome')).toBe(-(118_150 - 15_000 - 1_150));
    expect(net(l, 'vatOutput')).toBe(-15_000);
    expect(net(l, 'levyPayable')).toBe(-1_150);
  });

  it('a payment ahead of the stay is deferred revenue, not income', () => {
    const { lines, after } = transaction(EMPTY_STATE, postingLines({ kind: 'payment', amountCents: 50_000, vatCents: 0, levyCents: 0 }));
    expect(net(lines, 'bank')).toBe(50_000);
    expect(net(lines, 'deferredRevenue')).toBe(-50_000);
    expect(net(lines, 'accommodationIncome')).toBe(0);
    expect(after).toEqual({ receivable: 0, deferred: 50_000, depositHeld: 0 });
  });

  it('a night charged against a prepayment uses the prepayment up', () => {
    const paid = transaction(EMPTY_STATE, postingLines({ kind: 'payment', amountCents: 200_000, vatCents: 0, levyCents: 0 })).after;
    const { lines, after } = transaction(paid, postingLines(night));
    expect(after).toEqual({ receivable: 0, deferred: 200_000 - 118_150, depositHeld: 0 });
    // Deferred revenue debited by the night: the prepayment became income.
    expect(net(lines, 'deferredRevenue')).toBe(118_150);
  });

  it('a deposit never touches the guest balance', () => {
    const { after } = transaction(EMPTY_STATE, postingLines({ kind: 'deposit_held', amountCents: 300_000, vatCents: 0, levyCents: 0 }));
    expect(balanceOf(after)).toBe(0);
    expect(after.depositHeld).toBe(300_000);
  });

  it('refuses refunds beyond the credit and deposits beyond what is held', () => {
    const paid: FolioState = { receivable: 0, deferred: 10_000, depositHeld: 5_000 };
    expect(postingProblems(paid, { kind: 'refund', amountCents: 10_001, vatCents: 0, levyCents: 0 })).toHaveLength(1);
    expect(postingProblems(paid, { kind: 'refund', amountCents: 10_000, vatCents: 0, levyCents: 0 })).toEqual([]);
    expect(postingProblems(paid, { kind: 'deposit_returned', amountCents: 5_001, vatCents: 0, levyCents: 0 })).toHaveLength(1);
    expect(postingProblems(paid, { kind: 'deposit_forfeited', amountCents: 5_000, vatCents: 652, levyCents: 0 })).toEqual([]);
    expect(postingProblems(EMPTY_STATE, { kind: 'refund', amountCents: 1, vatCents: 0, levyCents: 0 })[0]).toMatch(/Nothing is in credit/);
    expect(postingProblems(EMPTY_STATE, { kind: 'extra', amountCents: 0, vatCents: 0, levyCents: 0 })).toHaveLength(1);
    expect(postingProblems(EMPTY_STATE, { kind: 'extra', amountCents: 100, vatCents: 90, levyCents: 20 })).toHaveLength(1);
    expect(postingProblems(EMPTY_STATE, { kind: 'payment', amountCents: 1.5, vatCents: 0, levyCents: 0 })).toHaveLength(1);
    // A zero night (complimentary) is recorded so the job does not look for it again.
    expect(postingProblems(EMPTY_STATE, { kind: 'room_night', amountCents: 0, vatCents: 0, levyCents: 0 })).toEqual([]);
    expect(transaction(EMPTY_STATE, postingLines({ kind: 'room_night', amountCents: 0, vatCents: 0, levyCents: 0 })).lines).toEqual([]);
  });

  it('a reversed deposit must still be held', () => {
    const s: FolioState = { receivable: 0, deferred: 0, depositHeld: 0 };
    expect(postingProblems(s, { kind: 'deposit_held', amountCents: 100, vatCents: 0, levyCents: 0 }, true)).toHaveLength(1);
    // Reversing a payment may leave the guest owing: a bounced EFT is a fact, not an error.
    expect(postingProblems(s, { kind: 'payment', amountCents: 100, vatCents: 0, levyCents: 0 }, true)).toEqual([]);
  });
});

describe('every folio balances (random folios)', () => {
  const KINDS: OriginalKind[] = ['room_night', 'room_charge', 'extra', 'payment', 'refund', 'deposit_held', 'deposit_returned', 'deposit_forfeited', 'ota_commission'];

  it('5,000 folios of up to 40 postings: every transaction balances and the ledger always equals the folio', () => {
    const r = rng(20261122);
    let checked = 0;
    for (let f = 0; f < 5_000; f++) {
      let state = { ...EMPTY_STATE };
      const books: Line[] = [];
      const posted: Array<PostingAmounts & { reversed?: boolean }> = [];
      const rows: Array<{ kind: any; originalKind: OriginalKind | null; amountCents: number }> = [];
      const steps = 1 + Math.floor(r() * 40);
      for (let s = 0; s < steps; s++) {
        const reverse = posted.length > 0 && r() < 0.15;
        let p: PostingAmounts;
        let lines: Line[];
        if (reverse) {
          const i = Math.floor(r() * posted.length);
          if (posted[i].reversed) continue;
          p = posted[i];
          if (postingProblems(state, p, true).length) continue;
          posted[i].reversed = true;
          lines = reverseLines(postingLines(p));
          rows.push({ kind: 'reversal', originalKind: p.kind, amountCents: p.amountCents });
        } else {
          const kind = KINDS[Math.floor(r() * KINDS.length)];
          const amount = kind === 'room_night' && r() < 0.05 ? 0 : 1 + Math.floor(r() * 500_000);
          const vat = ['room_night', 'room_charge', 'extra', 'deposit_forfeited'].includes(kind) ? vatInside(amount) : 0;
          const levy = kind === 'room_night' || kind === 'room_charge' ? Math.min(amount - vat, Math.floor(r() * 2_000)) : 0;
          p = { kind, amountCents: amount, vatCents: vat, levyCents: levy };
          if (postingProblems(state, p).length) continue;
          posted.push({ ...p });
          lines = postingLines(p);
          rows.push({ kind, originalKind: null, amountCents: amount });
        }
        const t = transaction(state, lines);
        // The transaction balances…
        expect(sum(t.lines, 'debit')).toBe(sum(t.lines, 'credit'));
        expect(t.lines.every((l) => (l.debit === 0) !== (l.credit === 0) && l.debit >= 0 && l.credit >= 0)).toBe(true);
        books.push(...t.lines);
        state = t.after;
        // …the folio is squared off: owed or paid ahead, never both…
        expect(state.receivable).toBeGreaterThanOrEqual(0);
        expect(state.deferred).toBeGreaterThanOrEqual(0);
        expect(Math.min(state.receivable, state.deferred)).toBe(0);
        expect(state.depositHeld).toBeGreaterThanOrEqual(0);
        checked++;
      }
      // …and the ledger, read back line by line, says what the postings say.
      const totals = summarise(rows);
      expect(z(net(books, 'guestLedger') + net(books, 'deferredRevenue'))).toBe(z(totals.balanceCents));
      expect(z(-net(books, 'depositsHeld'))).toBe(totals.depositHeldCents);
      expect(applyLines(EMPTY_STATE, books)).toEqual(state);
      expect(sum(books, 'debit')).toBe(sum(books, 'credit'));
      // Charges become income, VAT and levy to the cent; nothing else does.
      const income = -(net(books, 'accommodationIncome') + net(books, 'extrasIncome') + net(books, 'vatOutput') + net(books, 'levyPayable'));
      const forfeited = rows.reduce((s, x) => {
        const k = x.kind === 'reversal' ? x.originalKind : x.kind;
        return k === 'deposit_forfeited' ? s + (x.kind === 'reversal' ? -x.amountCents : x.amountCents) : s;
      }, 0);
      expect(z(income)).toBe(z(totals.chargesCents + forfeited));
      // The bank holds payments less refunds, deposits still held and kept, less commission.
      const kept = forfeited;
      expect(z(net(books, 'bank'))).toBe(z(totals.paymentsCents - totals.refundsCents + totals.depositHeldCents + kept - totals.commissionCents));
    }
    expect(checked).toBeGreaterThan(50_000);
  });

  it('guest and deposit effects agree with the lines for every kind', () => {
    for (const kind of KINDS) {
      const after = applyLines(EMPTY_STATE, postingLines({ kind, amountCents: 1_000, vatCents: 0, levyCents: 0 }));
      expect(balanceOf(after)).toBe(guestEffect(kind, 1_000));
      expect(after.depositHeld).toBe(depositEffect(kind, 1_000));
    }
  });
});

describe('spreading a stay over its nights', () => {
  const quote = (nights: Array<[string, number]>, levyBps = 100) => {
    const accommodationCents = nights.reduce((s, [, c]) => s + c, 0);
    const vatCents = vatInside(accommodationCents);
    const levyCents = Math.round(((accommodationCents - vatCents) * levyBps) / 10_000);
    return { nights: nights.map(([date, cents]) => ({ date, cents })), levyCents, totalCents: accommodationCents + levyCents, vatCents };
  };
  const totals = (n: ReturnType<typeof nightCharges>) => ({
    amount: n.reduce((s, x) => s + x.amountCents, 0), vat: n.reduce((s, x) => s + x.vatCents, 0), levy: n.reduce((s, x) => s + x.levyCents, 0),
  });

  it('follows the quote to the cent when sold at the quoted price', () => {
    const q = quote([['2026-12-24', 450_000], ['2026-12-25', 650_000], ['2026-12-26', 450_000]]);
    const n = nightCharges({ checkIn: '2026-12-24', checkOut: '2026-12-27', totalCents: q.totalCents, quote: q, tourismLevyBps: 100 });
    expect(n.map((x) => x.date)).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
    expect(n.map((x) => x.amountCents - x.levyCents)).toEqual([450_000, 650_000, 450_000]);
    expect(totals(n)).toEqual({ amount: q.totalCents, vat: q.vatCents, levy: q.levyCents });
  });

  it('spreads a negotiated total in the quote’s proportions and loses no cent', () => {
    const q = quote([['2027-01-01', 100_001], ['2027-01-02', 300_003], ['2027-01-03', 100_001]]);
    const n = nightCharges({ checkIn: '2027-01-01', checkOut: '2027-01-04', totalCents: 333_333, quote: q, tourismLevyBps: 100 });
    expect(totals(n).amount).toBe(333_333);
    expect(n[1].amountCents).toBeGreaterThan(n[0].amountCents * 2.9);
    for (const x of n) expect(x.vatCents + x.levyCents).toBeLessThanOrEqual(x.amountCents);
  });

  it('spreads evenly without a quote, carving the levy out at the property rate', () => {
    const n = nightCharges({ checkIn: '2027-02-01', checkOut: '2027-02-04', totalCents: 100_000, quote: null, tourismLevyBps: 100 });
    expect(totals(n).amount).toBe(100_000);
    expect(totals(n).levy).toBe(levyInside(100_000, 100));
    expect(totals(n).vat).toBe(vatInside(100_000 - levyInside(100_000, 100)));
    expect(Math.max(...n.map((x) => x.amountCents)) - Math.min(...n.map((x) => x.amountCents))).toBeLessThanOrEqual(1);
  });

  it('levyInside inverts the quote engine’s levy', () => {
    for (const acc of [1, 99, 1_000, 123_457, 99_999_999]) {
      const levy = Math.round(((acc - vatInside(acc)) * 100) / 10_000);
      expect(Math.abs(levyInside(acc + levy, 100) - levy)).toBeLessThanOrEqual(1);
    }
    expect(levyInside(50_000, 0)).toBe(0);
  });

  it('falls back to even when the quote no longer covers the stay (moved dates, price kept)', () => {
    const q = quote([['2027-03-01', 100_000]]);
    const n = nightCharges({ checkIn: '2027-03-05', checkOut: '2027-03-07', totalCents: 101_000, quote: q, tourismLevyBps: 100 });
    // Accommodation and levy are rounded separately, so an odd cent may land on either night.
    expect(n[0].amountCents + n[1].amountCents).toBe(101_000);
    expect(Math.abs(n[0].amountCents - n[1].amountCents)).toBeLessThanOrEqual(2);
  });

  it('a complimentary stay charges nothing, and a free night inside a stay is free', () => {
    expect(totals(nightCharges({ checkIn: '2027-04-01', checkOut: '2027-04-03', totalCents: 0, quote: null, tourismLevyBps: 100 })).amount).toBe(0);
    const q = quote([['2027-04-01', 200_000], ['2027-04-02', 0], ['2027-04-03', 200_000]]);
    const n = nightCharges({ checkIn: '2027-04-01', checkOut: '2027-04-04', totalCents: q.totalCents, quote: q, tourismLevyBps: 100 });
    expect(n[1]).toEqual({ date: '2027-04-02', amountCents: 0, vatCents: 0, levyCents: 0 });
  });

  it('long, expensive stays stay exact (no floating-point drift)', () => {
    const nights: Array<[string, number]> = [];
    for (let k = 0; k < 90; k++) nights.push([new Date(Date.UTC(2027, 5, 1 + k)).toISOString().slice(0, 10), 4_999_999 + (k % 7) * 1_000_003]);
    const q = quote(nights, 250);
    const n = nightCharges({ checkIn: nights[0][0], checkOut: '2027-08-30', totalCents: q.totalCents, quote: q, tourismLevyBps: 250 });
    expect(n).toHaveLength(90);
    expect(totals(n)).toEqual({ amount: q.totalCents, vat: q.vatCents, levy: q.levyCents });
    const odd = nightCharges({ checkIn: nights[0][0], checkOut: '2027-08-30', totalCents: 987_654_321, quote: q, tourismLevyBps: 250 });
    expect(totals(odd).amount).toBe(987_654_321);
    expect(odd.every((x) => x.amountCents >= 0 && x.vatCents >= 0 && x.levyCents >= 0)).toBe(true);
  });

  it('random stays: nights add up, nothing negative, VAT and levy inside each night', () => {
    const r = rng(42);
    for (let i = 0; i < 2_000; i++) {
      const len = 1 + Math.floor(r() * 30);
      const nights: Array<[string, number]> = Array.from({ length: len }, (_, k) => [
        new Date(Date.UTC(2027, 0, 1 + k)).toISOString().slice(0, 10), Math.floor(r() * 2_000_000),
      ]);
      const q = quote(nights, Math.floor(r() * 500));
      const total = r() < 0.5 ? q.totalCents : Math.floor(r() * 10_000_000);
      const checkOut = new Date(Date.UTC(2027, 0, 1 + len)).toISOString().slice(0, 10);
      const n = nightCharges({ checkIn: '2027-01-01', checkOut, totalCents: total, quote: r() < 0.8 ? q : null, tourismLevyBps: 100 });
      expect(n).toHaveLength(len);
      expect(totals(n).amount).toBe(total);
      for (const x of n) {
        expect(x.amountCents).toBeGreaterThanOrEqual(0);
        expect(x.vatCents).toBeGreaterThanOrEqual(0);
        expect(x.levyCents).toBeGreaterThanOrEqual(0);
        expect(x.vatCents + x.levyCents).toBeLessThanOrEqual(x.amountCents);
      }
    }
  });

  it('a night is due once slept and only before departure', () => {
    const n = nightCharges({ checkIn: '2026-11-17', checkOut: '2026-11-20', totalCents: 300, quote: null, tourismLevyBps: 0 });
    expect(nightsDue(n, '2026-11-19', '2026-11-20').map((x) => x.date)).toEqual(['2026-11-17', '2026-11-18']);
    expect(nightsDue(n, '2026-11-25', '2026-11-20').map((x) => x.date)).toEqual(['2026-11-17', '2026-11-18', '2026-11-19']);
    expect(nightsDue(n, '2026-11-17', '2026-11-20')).toEqual([]);
  });

  it('bad dates give no nights rather than throwing', () => {
    expect(nightCharges({ checkIn: '2026-02-30', checkOut: '2026-03-02', totalCents: 1, quote: null, tourismLevyBps: 0 })).toEqual([]);
    expect(nightCharges({ checkIn: '2026-03-02', checkOut: '2026-03-02', totalCents: 1, quote: null, tourismLevyBps: 0 })).toEqual([]);
  });
});

describe('chart of accounts', () => {
  it('has the accounts the plan names, with unique codes', () => {
    const codes = Object.values(CHART).map((a) => a.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(Object.keys(CHART)).toEqual(expect.arrayContaining([
      'accommodationIncome', 'extrasIncome', 'deferredRevenue', 'vatOutput', 'levyPayable', 'depositsHeld', 'otaCommission', 'bank',
    ]));
  });
});
