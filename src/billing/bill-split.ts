import { Contact } from '../models/contact.model';
import { BillingShare } from '../models/guardian.model';

export type { BillingShare };

/**
 * Dividing a family's bill between its parents (pure — no Nest deps). The
 * bill is worked out once for the family; this only divides what is due.
 * All arithmetic is in whole cents, so the parts always add up to the bill.
 */

/** An extra parent who pays part of a month's bill. */
export interface BillPayer {
  contact_id: string;
  name: string;
  kind: BillingShare['kind'];
  value: number;
}

const toCents = (value: number): number => Math.round(value * 100);

/** The share in force in a month ('YYYY-MM'); null when they pay nothing. */
export function shareInForce(
  shares: BillingShare[] | undefined,
  month: string,
): BillingShare | null {
  let latest: BillingShare | null = null;
  for (const share of shares ?? []) {
    if (share.from_month > month) continue;
    if (!latest || share.from_month > latest.from_month) latest = share;
  }
  return latest && latest.value > 0 ? latest : null;
}

/** True when someone pays a share in the month, or will in a later one. */
export function hasShareFrom(
  shares: BillingShare[] | undefined,
  month: string,
): boolean {
  return (
    shareInForce(shares, month) !== null ||
    (shares ?? []).some((s) => s.from_month > month && s.value > 0)
  );
}

/** The extra parents who pay part of a family's bill in a month, by name. */
export function payersOf(
  mainId: string,
  contacts: Contact[],
  month: string,
): BillPayer[] {
  const payers: BillPayer[] = [];
  for (const contact of contacts) {
    if (contact.family_id !== mainId) continue;
    const share = shareInForce(contact.billing_shares, month);
    if (!share) continue;
    payers.push({
      contact_id: contact.id!,
      name:
        `${contact.first_name ?? ''} ${contact.last_name ?? ''}`.trim() ||
        (contact.email ?? ''),
      kind: share.kind,
      value: share.value,
    });
  }
  return payers.sort((a, b) => a.name.localeCompare(b.name));
}

/** The payers' percentages added up (exact to two decimals). */
export function percentTotal(
  payers: Pick<BillPayer, 'kind' | 'value'>[],
): number {
  return (
    payers
      .filter((p) => p.kind === 'percent')
      .reduce((sum, p) => sum + toCents(p.value), 0) / 100
  );
}

/**
 * Divides a month's dues. Returns, for each due, the main parent's part and
 * then each payer's, in the order given.
 *
 *   percent — that much of every due, rounded down to the cent;
 *   fixed   — a monthly amount spread over what is left of the dues in
 *             proportion, and never more than that;
 *   main    — whatever remains, so they carry the odd cent.
 */
export function splitAmounts(
  amounts: number[],
  payers: Pick<BillPayer, 'kind' | 'value'>[],
): number[][] {
  const left = amounts.map(toCents);
  const parts = left.map(() => payers.map(() => 0));
  const take = (due: number, payer: number, cents: number): void => {
    parts[due][payer] = cents;
    left[due] -= cents;
  };

  const dues = [...left];
  payers.forEach((payer, p) => {
    if (payer.kind !== 'percent') return;
    // Hundredths of a percent, so 33.3% is exact.
    const rate = toCents(payer.value);
    dues.forEach((due, d) => {
      take(d, p, Math.min(left[d], Math.floor((due * rate) / 10000)));
    });
  });

  payers.forEach((payer, p) => {
    if (payer.kind !== 'fixed') return;
    const open = [...left];
    const total = open.reduce((sum, cents) => sum + cents, 0);
    if (total === 0) return;
    const fixed = Math.min(toCents(payer.value), total);
    // Rounding the running total makes the last due take what is left over.
    let seen = 0;
    let taken = 0;
    open.forEach((cents, d) => {
      seen += cents;
      const upTo = Math.floor((fixed * seen) / total);
      take(d, p, upTo - taken);
      taken = upTo;
    });
  });

  return parts.map((row, d) => [left[d], ...row].map((cents) => cents / 100));
}
