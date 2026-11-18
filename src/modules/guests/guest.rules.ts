/**
 * Pure guest rules: occasions, identity documents and the consent that special
 * personal information needs. No Nest, no database, so test/guest-rules.spec.ts
 * can pin them and the Today screen can reuse them.
 */

export const OCCASION_KINDS = ['birthday', 'anniversary', 'honeymoon', 'celebration', 'other'] as const;
export type OccasionKind = (typeof OCCASION_KINDS)[number];
export const OCCASION_LABELS: Record<OccasionKind, string> = {
  birthday: 'Birthday',
  anniversary: 'Anniversary',
  honeymoon: 'Honeymoon',
  celebration: 'Celebration',
  other: 'Occasion',
};

export const ID_KINDS = ['sa_id', 'passport', 'other'] as const;
export type IdKind = (typeof ID_KINDS)[number];

export const CONSENT_METHODS = ['verbal', 'written', 'email', 'online'] as const;
export type ConsentMethod = (typeof CONSENT_METHODS)[number];

/** The wording a guest agrees to when the desk records it verbally; the API stores whatever was actually said. */
export const SPECIAL_CONSENT_WORDING =
  'I agree that the property may keep my allergy, dietary, health and accessibility notes to look after me during my stays, and that I can ask for them to be removed at any time.';

/** Allergies and health notes are special personal information under POPIA s26. */
export interface SpecialInfo {
  allergies?: string | null;
  dietary?: string | null;
  health?: string | null;
  accessibility?: string | null;
}
export const SPECIAL_FIELDS = ['allergies', 'dietary', 'health', 'accessibility'] as const;

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const pad = (n: number) => String(n).padStart(2, '0');

/** 29 February is a real birthday; the year it falls in decides when it is celebrated. */
export function occasionDateProblem(month: number, day: number, year?: number | null): string | null {
  if (!Number.isInteger(month) || month < 1 || month > 12) return 'Month must be 1 to 12.';
  if (!Number.isInteger(day) || day < 1 || day > DAYS_IN_MONTH[month - 1]) return 'That day does not exist in that month.';
  if (year != null) {
    if (!Number.isInteger(year) || year < 1900 || year > 2100) return 'Year must be between 1900 and 2100.';
    if (month === 2 && day === 29 && !isLeap(year)) return `${year} was not a leap year.`;
  }
  return null;
}

/** The occasion's date in a given year; 29 Feb falls on 28 Feb in a common year. */
export function occasionIn(year: number, month: number, day: number): string {
  const d = month === 2 && day === 29 && !isLeap(year) ? 28 : day;
  return `${year}-${pad(month)}-${pad(d)}`;
}

/**
 * The first date the occasion falls on within [from, to] (inclusive, ISO
 * dates), or null. Windows that cross New Year are handled by trying both
 * years.
 */
export function occasionWithin(month: number, day: number, from: string, to: string): string | null {
  const y0 = Number(from.slice(0, 4));
  const y1 = Number(to.slice(0, 4));
  for (let y = y0; y <= y1; y++) {
    const d = occasionIn(y, month, day);
    if (d >= from && d <= to) return d;
  }
  return null;
}

/** Display form of an identity number: never more than the last four. */
export function maskId(number: string | null | undefined): string {
  const s = String(number ?? '').replace(/\s+/g, '');
  if (!s) return '';
  return `•••• ${s.slice(-4)}`;
}

/**
 * A South African ID number: 13 digits, a real date of birth, and the Luhn
 * check digit. Returns why it is wrong, or null. Passports and other
 * documents are only checked for shape.
 */
export function idNumberProblem(kind: IdKind, raw: string): string | null {
  const s = raw.replace(/\s+/g, '').toUpperCase();
  if (!s) return 'Enter the document number.';
  if (kind === 'sa_id') {
    if (!/^\d{13}$/.test(s)) return 'A South African ID number has 13 digits.';
    const mm = Number(s.slice(2, 4));
    const dd = Number(s.slice(4, 6));
    if (mm < 1 || mm > 12 || dd < 1 || dd > DAYS_IN_MONTH[mm - 1]) return 'That ID number does not start with a real date of birth.';
    if (!luhn(s)) return 'That ID number fails its check digit. Check it against the document.';
    return null;
  }
  if (!/^[A-Z0-9-]{5,20}$/.test(s)) return 'A document number is 5 to 20 letters and digits.';
  return null;
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

/** Trimmed special information with empty fields dropped; null when nothing is left. */
export function cleanSpecial(input: SpecialInfo | null | undefined): SpecialInfo | null {
  if (!input) return null;
  const out: SpecialInfo = {};
  for (const f of SPECIAL_FIELDS) {
    const v = (input[f] ?? '').toString().trim();
    if (v) out[f] = v.slice(0, 2000);
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Whether special information may be stored. POPIA s27(1)(a): only with the
 * guest's consent, so storing it needs a consent already on file or one
 * recorded with this write.
 */
export function specialWriteProblem(info: SpecialInfo | null, consentOnFile: boolean, consentGiven: boolean): string | null {
  if (!info) return null;
  if (consentOnFile || consentGiven) return null;
  return "Record the guest's consent before saving allergy, dietary, health or accessibility notes.";
}
