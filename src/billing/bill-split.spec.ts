import { Contact } from '../models/contact.model';
import {
  BillingShare,
  BillPayer,
  hasShareFrom,
  payersOf,
  percentTotal,
  shareInForce,
  splitAmounts,
} from './bill-split';

const share = (
  from_month: string,
  value: number,
  kind: BillingShare['kind'] = 'percent',
): BillingShare => ({ from_month, kind, value });
const payer = (
  value: number,
  kind: BillPayer['kind'] = 'percent',
  contact_id = 'x',
): BillPayer => ({ contact_id, name: contact_id, kind, value });

describe('shareInForce', () => {
  it('is the latest share not after the month', () => {
    const shares = [share('2026-11', 25), share('2026-09', 50)];
    expect(shareInForce(shares, '2026-08')).toBeNull();
    expect(shareInForce(shares, '2026-09')?.value).toBe(50);
    expect(shareInForce(shares, '2026-10')?.value).toBe(50);
    expect(shareInForce(shares, '2026-11')?.value).toBe(25);
    expect(shareInForce(shares, '2027-01')?.value).toBe(25);
  });

  it('a value of 0 ends the split', () => {
    const shares = [share('2026-09', 50), share('2026-11', 0)];
    expect(shareInForce(shares, '2026-10')?.value).toBe(50);
    expect(shareInForce(shares, '2026-11')).toBeNull();
  });

  it('is null for someone who never had one', () => {
    expect(shareInForce(undefined, '2026-09')).toBeNull();
    expect(shareInForce([], '2026-09')).toBeNull();
  });
});

describe('hasShareFrom', () => {
  it('sees a share in force in the month, or starting later', () => {
    expect(hasShareFrom([share('2026-09', 50)], '2026-12')).toBe(true);
    expect(hasShareFrom([share('2027-02', 50)], '2026-12')).toBe(true);
  });

  it('does not count one that has ended', () => {
    const ended = [share('2026-09', 50), share('2026-12', 0)];
    expect(hasShareFrom(ended, '2026-12')).toBe(false);
    expect(hasShareFrom(ended, '2026-11')).toBe(true);
    expect(hasShareFrom(undefined, '2026-12')).toBe(false);
  });
});

describe('payersOf', () => {
  const contact = (over: Partial<Contact>): Contact => over as Contact;

  it('lists the family’s payers for the month by name', () => {
    const contacts = [
      contact({ id: 'm', first_name: 'Ada', billing_shares: [] }),
      contact({
        id: 'w',
        first_name: 'Will',
        last_name: 'King',
        family_id: 'm',
        billing_shares: [share('2026-09', 25)],
      }),
      contact({
        id: 'b',
        first_name: 'Bea',
        family_id: 'm',
        billing_shares: [share('2026-09', 40, 'fixed')],
      }),
      contact({
        id: 'later',
        first_name: 'Al',
        family_id: 'm',
        billing_shares: [share('2026-10', 10)],
      }),
      contact({ id: 'none', first_name: 'Cy', family_id: 'm' }),
      contact({
        id: 'other',
        first_name: 'Di',
        family_id: 'n',
        billing_shares: [share('2026-09', 50)],
      }),
    ];
    expect(payersOf('m', contacts, '2026-09')).toEqual([
      { contact_id: 'b', name: 'Bea', kind: 'fixed', value: 40 },
      { contact_id: 'w', name: 'Will King', kind: 'percent', value: 25 },
    ]);
    expect(payersOf('m', contacts, '2026-08')).toEqual([]);
  });

  it('falls back to the email for someone without a name', () => {
    const nameless = contact({
      id: 'x',
      email: 'x@example.com',
      family_id: 'm',
      billing_shares: [share('2026-09', 50)],
    });
    expect(payersOf('m', [nameless], '2026-09')[0].name).toBe('x@example.com');
    expect(payersOf('m', [{ ...nameless, email: '' }], '2026-09')[0].name).toBe(
      '',
    );
  });
});

describe('percentTotal', () => {
  it('adds the percentages exactly and ignores fixed amounts', () => {
    expect(
      percentTotal([
        payer(33.33),
        payer(33.33),
        payer(33.34),
        payer(9, 'fixed'),
      ]),
    ).toBe(100);
    expect(percentTotal([])).toBe(0);
  });
});

describe('splitAmounts (each due: the main parent, then the payers)', () => {
  it('the main parent carries the odd cent', () => {
    expect(splitAmounts([125.31], [payer(50)])).toEqual([[62.66, 62.65]]);
  });

  it('percentages are exact to the cent', () => {
    // 100.00 x 33.3% is 33.30, not the 33.29 floating point would floor to.
    expect(splitAmounts([100], [payer(33.3)])).toEqual([[66.7, 33.3]]);
    expect(splitAmounts([0.29], [payer(100)])).toEqual([[0, 0.29]]);
  });

  it('several percentages can cover the whole bill', () => {
    expect(
      splitAmounts([100.01], [payer(50), payer(50, 'percent', 'y')]),
    ).toEqual([[0.01, 50, 50]]);
  });

  it('a fixed monthly amount is spread over the dues in proportion', () => {
    expect(splitAmounts([200, 100], [payer(100, 'fixed')])).toEqual([
      [133.34, 66.66],
      [66.66, 33.34],
    ]);
  });

  it('a fixed amount is never more than the bill', () => {
    expect(splitAmounts([60, 40], [payer(500, 'fixed')])).toEqual([
      [0, 60],
      [0, 40],
    ]);
  });

  it('fixed amounts over the bill are filled in order', () => {
    expect(
      splitAmounts([100], [payer(80, 'fixed'), payer(80, 'fixed', 'y')]),
    ).toEqual([[0, 80, 20]]);
  });

  it('percentages are of the whole bill, fixed amounts come from the rest', () => {
    expect(
      splitAmounts([100], [payer(80, 'fixed'), payer(50, 'percent', 'y')]),
    ).toEqual([[0, 50, 50]]);
  });

  it('a due of nothing divides into nothing', () => {
    expect(splitAmounts([0, 50], [payer(50), payer(10, 'fixed', 'y')])).toEqual(
      [
        [0, 0, 0],
        [15, 25, 10],
      ],
    );
    expect(splitAmounts([0], [payer(10, 'fixed')])).toEqual([[0, 0]]);
  });

  it('always adds up to the bill, whatever the numbers', () => {
    for (let i = 1; i < 400; i++) {
      const dues = [i * 1.37, i * 0.91, i * 2.03].map(
        (v) => Math.round(v * 100) / 100,
      );
      const parts = splitAmounts(dues, [
        payer(33.33),
        payer(i * 0.77, 'fixed', 'y'),
        payer(i / 7, 'fixed', 'z'),
      ]);
      parts.forEach((row, d) => {
        expect(row.every((v) => v >= 0)).toBe(true);
        expect(Math.round(row.reduce((a, b) => a + b, 0) * 100)).toBe(
          Math.round(dues[d] * 100),
        );
      });
    }
  });
});
