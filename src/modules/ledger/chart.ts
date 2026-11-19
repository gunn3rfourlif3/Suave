import type { AccountType } from './account.entity';

/**
 * Suave's chart of accounts. Every vendor gets the same codes (one set of
 * books per operator, because VAT is registered per legal entity, not per
 * property); a folio says which property its money belongs to.
 *
 * Codes are fixed, because postings name accounts by key and the chart is
 * created on demand from this list. Renaming an account here is safe; changing
 * a code is a migration.
 *
 * The guest ledger is not in the plan's list but double entry needs it: a
 * night charged and not yet paid is money the guest owes, and it has to sit
 * somewhere other than the bank.
 */
export const CHART = {
  bank: { code: '1000', name: 'Bank', type: 'asset' },
  guestLedger: { code: '1100', name: 'Guest ledger', type: 'asset' },
  depositsHeld: { code: '2000', name: 'Guest deposits held', type: 'liability' },
  deferredRevenue: { code: '2100', name: 'Deferred revenue (guest prepayments)', type: 'liability' },
  vatOutput: { code: '2200', name: 'VAT output', type: 'liability' },
  levyPayable: { code: '2300', name: 'Tourism levy payable', type: 'liability' },
  accommodationIncome: { code: '4000', name: 'Accommodation income', type: 'income' },
  extrasIncome: { code: '4100', name: 'Extras income', type: 'income' },
  otaCommission: { code: '5000', name: 'OTA commission expense', type: 'expense' },
} as const satisfies Record<string, { code: string; name: string; type: AccountType }>;

export type AccountKey = keyof typeof CHART;
export const ACCOUNT_KEYS = Object.keys(CHART) as AccountKey[];
export const keyForCode = (code: string): AccountKey | undefined => ACCOUNT_KEYS.find((k) => CHART[k].code === code);

/** Assets and expenses grow with debits; the rest with credits. */
export const debitNormal = (type: AccountType) => type === 'asset' || type === 'expense';
