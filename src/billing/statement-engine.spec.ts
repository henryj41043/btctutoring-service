import { Student } from '../models/student.model';
import { Contact } from '../models/contact.model';
import { BillingRecord } from '../models/billing-record.model';
import { PackageCatalog } from './package-config';
import {
  applyRecords,
  buildLegacyStatement,
  buildStatement,
  buildStatements,
  countSlotsBetween,
  dateKey,
  dayBefore,
  isBillableInMonth,
  keyOf,
  parseMonth,
  segmentLine,
  segmentsOf,
  splitKindOf,
  StatementLine,
  studentLines,
  studentNeedsAttention,
  billingWindow,
  cycleOf,
  serviceBounds,
  Statement,
  weeklyDues,
} from './statement-engine';

const catalog: PackageCatalog = {
  Start: { monthlyCost: 273, sessionsPerWeek: 1, sessionLengthMin: 45 },
  Succeed: { monthlyCost: 456, sessionsPerWeek: 2, sessionLengthMin: 45 },
  // A ghost package: sessions and payroll as usual, nothing charged.
  Ghost: { monthlyCost: 0, sessionsPerWeek: 1, sessionLengthMin: 45 },
};

// September 2026: the 1st is a Tuesday. Mondays 7, 14, 21, 28;
// Wednesdays 2, 9, 16, 23, 30; Fridays 4, 11, 18, 25.
const Y = 2026;
const SEP = 8;
const MONDAY = [{ weekday: 'MONDAY', start_time: '10:00', end_time: '10:45' }];
const WED_FRI = [
  { weekday: 'WEDNESDAY', start_time: '10:00', end_time: '10:45' },
  { weekday: 'FRIDAY', start_time: '10:00', end_time: '10:45' },
];

const student = (overrides: Partial<Student> = {}): Student =>
  ({
    id: 's-1',
    contact_id: 'c-1',
    name: 'Pat',
    status: 'Active Student',
    package: 'Start',
    package_start_date: '2026-05-01T00:00:00',
    schedule: MONDAY,
    ...overrides,
  }) as Student;

const contact = (overrides: Partial<Contact> = {}): Contact =>
  ({
    id: 'c-1',
    first_name: 'Robin',
    last_name: 'Reed',
    billing_cycle: 'monthly',
    ...overrides,
  }) as Contact;

const statementFor = (
  students: Student[],
  c: Contact = contact(),
  records: BillingRecord[] = [],
  month = SEP,
) => buildStatement(c, students, records, Y, month, catalog)!;

describe('date helpers', () => {
  it('dateKey pads a 0-indexed month and the day', () => {
    expect(dateKey(2026, 0, 5)).toBe('2026-01-05');
    expect(dateKey(2026, 11, 31)).toBe('2026-12-31');
  });

  it('keyOf keeps the date part and rejects junk', () => {
    expect(keyOf('2026-09-14T00:00:00')).toBe('2026-09-14');
    expect(keyOf('2026-09-14')).toBe('2026-09-14');
    expect(keyOf('2026-09')).toBeUndefined();
    expect(keyOf(undefined)).toBeUndefined();
    expect(keyOf(null)).toBeUndefined();
    expect(keyOf(5 as unknown as string)).toBeUndefined();
  });

  it('dayBefore crosses month and year boundaries', () => {
    expect(dayBefore('2026-09-14')).toBe('2026-09-13');
    expect(dayBefore('2026-10-01')).toBe('2026-09-30');
    expect(dayBefore('2027-01-01')).toBe('2026-12-31');
  });

  it('parseMonth accepts YYYY-MM only', () => {
    expect(parseMonth('2026-09')).toEqual({ year: 2026, month: 8 });
    expect(parseMonth('2026-01')).toEqual({ year: 2026, month: 0 });
    expect(parseMonth('2026-12')).toEqual({ year: 2026, month: 11 });
    expect(parseMonth('2026-13')).toBeNull();
    expect(parseMonth('2026-00')).toBeNull();
    expect(parseMonth('2026-9')).toBeNull();
    expect(parseMonth('x2026-09')).toBeNull();
    expect(parseMonth('2026-09-01')).toBeNull();
    expect(parseMonth(undefined as unknown as string)).toBeNull();
  });

  it('countSlotsBetween counts inclusive bounds', () => {
    expect(countSlotsBetween(MONDAY, '2026-09-01', '2026-09-30')).toBe(4);
    expect(countSlotsBetween(MONDAY, '2026-09-14', '2026-09-30')).toBe(3);
    expect(countSlotsBetween(MONDAY, '2026-09-15', '2026-09-30')).toBe(2);
    expect(countSlotsBetween(MONDAY, '2026-09-01', '2026-09-14')).toBe(2);
    expect(countSlotsBetween(MONDAY, '2026-09-01', '2026-09-13')).toBe(1);
    expect(countSlotsBetween(WED_FRI, '2026-09-01', '2026-09-30')).toBe(9);
    expect(countSlotsBetween([], '2026-09-01', '2026-09-30')).toBe(0);
  });

  it('countSlotsBetween counts two slots on the same weekday twice', () => {
    expect(
      countSlotsBetween([...MONDAY, ...MONDAY], '2026-09-01', '2026-09-30'),
    ).toBe(8);
  });
});

describe('segmentsOf', () => {
  it('a plain student is one open segment from the start date', () => {
    expect(segmentsOf(student())).toEqual([
      expect.objectContaining({
        package: 'Start',
        start: '2026-05-01',
        schedule: MONDAY,
      }),
    ]);
    expect(segmentsOf(student())[0].end).toBeUndefined();
  });

  it('a student without a package has no current segment', () => {
    expect(segmentsOf(student({ package: '' }))).toEqual([]);
  });

  it('history comes first and malformed history is dropped', () => {
    const segments = segmentsOf(
      student({
        package_history: [
          { package: 'Succeed', start: '2026-01-01', end: '2026-04-30' },
          { package: '', start: '2026-01-01', end: '2026-04-30' },
          { package: 'Succeed', start: '', end: '2026-04-30' },
          { package: 'Succeed', start: '2026-01-01', end: '' },
          null as never,
        ],
      }),
    );
    expect(segments.map((s) => s.package)).toEqual(['Succeed', 'Start']);
  });

  it('scheduled changes close the segment before them', () => {
    const segments = segmentsOf(
      student({
        price_override: 250,
        discount_percent: 10,
        pending_changes: [
          { package: 'Succeed', effective: '2026-10-01', schedule: WED_FRI },
          { package: 'Start', effective: '2026-11-15', price_override: 200 },
        ],
      }),
    );
    expect(segments).toHaveLength(3);
    expect(segments[0]).toEqual(
      expect.objectContaining({
        package: 'Start',
        end: '2026-09-30',
        price_override: 250,
        discount_percent: 10,
      }),
    );
    expect(segments[1]).toEqual(
      expect.objectContaining({
        package: 'Succeed',
        start: '2026-10-01',
        end: '2026-11-14',
        schedule: WED_FRI,
        discount_percent: 10,
      }),
    );
    // The override resets on a change unless the change carries one.
    expect(segments[1].price_override).toBeUndefined();
    // A change without its own schedule inherits the one in force before it.
    expect(segments[2]).toEqual(
      expect.objectContaining({
        package: 'Start',
        start: '2026-11-15',
        schedule: WED_FRI,
        price_override: 200,
      }),
    );
    expect(segments[2].end).toBeUndefined();
  });

  it('a change with an empty schedule inherits the current one', () => {
    const segments = segmentsOf(
      student({
        pending_changes: [
          { package: 'Succeed', effective: '2026-10-01', schedule: [] },
        ],
      }),
    );
    expect(segments[1].schedule).toEqual(MONDAY);
  });

  it('the service end date cuts every segment off', () => {
    const segments = segmentsOf(
      student({
        service_end_date: '2026-10-20',
        package_history: [
          { package: 'Succeed', start: '2026-01-01', end: '2026-04-30' },
        ],
        pending_changes: [
          { package: 'Succeed', effective: '2026-10-01' },
          { package: 'Start', effective: '2026-11-01' },
        ],
      }),
    );
    expect(segments.map((s) => [s.package, s.start, s.end])).toEqual([
      ['Succeed', '2026-01-01', '2026-04-30'],
      ['Start', '2026-05-01', '2026-09-30'],
      ['Succeed', '2026-10-01', '2026-10-20'],
    ]);
  });

  it('a segment starting on the end date survives', () => {
    const segments = segmentsOf(
      student({
        service_end_date: '2026-10-01',
        pending_changes: [{ package: 'Succeed', effective: '2026-10-01' }],
      }),
    );
    expect(segments[1]).toEqual(
      expect.objectContaining({ start: '2026-10-01', end: '2026-10-01' }),
    );
  });

  it('a legacy student without a start date stays open at the start', () => {
    const segments = segmentsOf(
      student({
        package_start_date: undefined,
        service_end_date: '2026-09-18',
      }),
    );
    expect(segments).toHaveLength(1);
    expect(segments[0].start).toBeUndefined();
    expect(segments[0].end).toBe('2026-09-18');
  });
});

describe('billingWindow — the straddling weeks rule', () => {
  it('is the calendar month when no service edge falls in a straddling week', () => {
    expect(billingWindow({}, Y, SEP)).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
    });
    expect(billingWindow({ start: '2026-05-01' }, Y, SEP)).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
    });
    // Mon Sep 14 is in a week entirely inside September.
    expect(
      billingWindow({ start: '2026-09-14', end: '2026-09-18' }, Y, SEP),
    ).toEqual({ from: '2026-09-01', to: '2026-09-30' });
  });

  it("a start in the previous month's last week moves that week: September grows, October shrinks", () => {
    const bounds = { start: '2026-10-01' };
    expect(billingWindow(bounds, Y, SEP)).toEqual({
      from: '2026-09-01',
      to: '2026-10-03',
    });
    expect(billingWindow(bounds, Y, 9)).toEqual({
      from: '2026-10-04',
      to: '2026-10-31',
    });
    // A start in a week that belongs to its own month: nothing moves.
    expect(billingWindow({ start: '2026-10-05' }, Y, SEP)).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
    });
    expect(billingWindow({ start: '2026-10-05' }, Y, 9)).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
    });
  });

  it("a start in the next month's first week moves that week forward", () => {
    // Mon Aug 31 is in the Aug 30–Sep 5 week, a September week.
    const bounds = { start: '2026-08-31' };
    expect(billingWindow(bounds, Y, 7)).toEqual({
      from: '2026-08-01',
      to: '2026-08-29',
    });
    expect(billingWindow(bounds, Y, SEP)).toEqual({
      from: '2026-08-30',
      to: '2026-09-30',
    });
  });

  it('an end works the same way at the far side', () => {
    // Tue Dec 1 is in the Nov 29–Dec 5 week, a December week.
    const bounds = { start: '2026-05-01', end: '2026-12-01' };
    expect(billingWindow(bounds, Y, 10)).toEqual({
      from: '2026-11-01',
      to: '2026-11-28',
    });
    expect(billingWindow(bounds, Y, 11)).toEqual({
      from: '2026-11-29',
      to: '2026-12-31',
    });
    // Fri Oct 2 ends in a September week: October loses Oct 1–3.
    expect(billingWindow({ end: '2026-10-02' }, Y, SEP)).toEqual({
      from: '2026-09-01',
      to: '2026-10-03',
    });
    expect(billingWindow({ end: '2026-10-02' }, Y, 9)).toEqual({
      from: '2026-10-04',
      to: '2026-10-31',
    });
  });

  it('serviceBounds reads the first start and the last end of the segments', () => {
    expect(serviceBounds([])).toEqual({});
    expect(
      serviceBounds([
        { package: 'Start', start: '2026-05-01', end: '2026-09-13' },
        { package: 'Succeed', start: '2026-09-14', end: '2026-12-01' },
      ]),
    ).toEqual({ start: '2026-05-01', end: '2026-12-01' });
    expect(serviceBounds([{ package: 'Start' }])).toEqual({
      start: undefined,
      end: undefined,
    });
  });
});

describe('segmentLine — the one proration rule', () => {
  const line = (segment: Parameters<typeof segmentLine>[0], month = SEP) =>
    segmentLine(segment, { id: 's-1', name: 'Pat' }, Y, month, catalog);

  it('a segment covering the month bills the full price', () => {
    expect(
      line({ package: 'Start', start: '2026-05-01', schedule: MONDAY }),
    ).toEqual({
      student_id: 's-1',
      student_name: 'Pat',
      kind: 'package',
      package: 'Start',
      from: '2026-09-01',
      to: '2026-09-30',
      sessions_billed: 4,
      sessions_in_month: 4,
      rate: 63,
      monthly_price: 273,
      amount: 273,
      discount_percent: 0,
      discount_amount: 0,
      net: 273,
      flags: [],
    });
  });

  it('bills the days of the window it is given, not the calendar month', () => {
    const window = { from: '2026-09-01', to: '2026-10-03' };
    expect(
      segmentLine(
        { package: 'Succeed', start: '2026-10-01', schedule: WED_FRI },
        { id: 's-1', name: 'Pat' },
        Y,
        SEP,
        catalog,
        window,
      ),
    ).toEqual(
      expect.objectContaining({
        from: '2026-10-01',
        to: '2026-10-03',
        sessions_billed: 1,
        sessions_in_month: 10,
        amount: 52.62,
        flags: ['prorated_start'],
      }),
    );
    // A continuing segment fills a shortened window and is still full.
    expect(
      segmentLine(
        { package: 'Start', start: '2026-05-01', schedule: MONDAY },
        { id: 's-1', name: 'Pat' },
        Y,
        9,
        catalog,
        { from: '2026-10-04', to: '2026-10-31' },
      ),
    ).toEqual(
      expect.objectContaining({
        from: '2026-10-04',
        to: '2026-10-31',
        sessions_billed: 4,
        sessions_in_month: 4,
        amount: 273,
        flags: [],
      }),
    );
  });

  it('a segment outside the month contributes nothing', () => {
    expect(
      line({ package: 'Start', start: '2026-10-01', schedule: MONDAY }),
    ).toBeNull();
    expect(
      line({
        package: 'Start',
        start: '2026-05-01',
        end: '2026-08-31',
        schedule: MONDAY,
      }),
    ).toBeNull();
  });

  it('a segment touching the month by one day is kept', () => {
    expect(
      line({ package: 'Start', start: '2026-09-30', schedule: MONDAY })!.from,
    ).toBe('2026-09-30');
    expect(
      line({
        package: 'Start',
        start: '2026-05-01',
        end: '2026-09-01',
        schedule: MONDAY,
      })!.to,
    ).toBe('2026-09-01');
  });

  it.each([
    ['2026-09-01', 4, 273, []],
    ['2026-09-07', 4, 273, []],
    ['2026-09-08', 3, 189, ['prorated_start']],
    ['2026-09-14', 3, 189, ['prorated_start']],
    ['2026-09-29', 0, 0, ['prorated_start']],
  ])('start %s bills %i session(s) = $%d', (start, sessions, amount, flags) => {
    const l = line({ package: 'Start', start, schedule: MONDAY })!;
    expect(l.sessions_billed).toBe(sessions);
    expect(l.amount).toBe(amount);
    expect(l.flags).toEqual(flags);
  });

  it.each([
    ['2026-09-18', 2, 126, ['prorated_end']],
    ['2026-09-27', 3, 189, ['prorated_end']],
    // Mirror rule: an end on or after the last session is a full month.
    ['2026-09-28', 4, 273, []],
    ['2026-09-30', 4, 273, []],
    ['2026-09-06', 0, 0, ['prorated_end']],
  ])('end %s bills %i session(s) = $%d', (end, sessions, amount, flags) => {
    const l = line({
      package: 'Start',
      start: '2026-05-01',
      end,
      schedule: MONDAY,
    })!;
    expect(l.sessions_billed).toBe(sessions);
    expect(l.amount).toBe(amount);
    expect(l.flags).toEqual(flags);
  });

  it('a start and an end in the same month carry both flags', () => {
    const l = line({
      package: 'Start',
      start: '2026-09-08',
      end: '2026-09-22',
      schedule: MONDAY,
    })!;
    expect(l.sessions_billed).toBe(2);
    expect(l.amount).toBe(126);
    expect(l.flags).toEqual(['prorated_start', 'prorated_end']);
  });

  it('a partial month is capped at the monthly price', () => {
    // March 2027 has five Mondays (1, 8, 15, 22, 29): ending on the 23rd
    // leaves 4 sessions x $63 = $252 (under), but a $200 price caps it.
    const l = segmentLine(
      {
        package: 'Start',
        start: '2026-05-01',
        end: '2027-03-23',
        schedule: MONDAY,
        price_override: 200,
      },
      { id: 's-1', name: 'Pat' },
      2027,
      2,
      catalog,
    )!;
    // $200 x 12 / 52 = $46.15 per session; 4 sessions = $184.60.
    expect(l.rate).toBe(46.15);
    expect(l.amount).toBe(184.6);
    const capped = segmentLine(
      {
        package: 'Custom',
        custom_monthly_cost: 100,
        custom_sessions_per_week: 1,
        custom_session_length_min: 45,
        start: '2027-03-02',
        schedule: [...MONDAY, ...MONDAY, ...MONDAY],
        first_week_sessions: [],
      },
      { id: 's-1', name: 'Pat' },
      2027,
      2,
      catalog,
    )!;
    // 12 of 15 sessions x $23.08 = $276.96, capped at the $100 monthly price.
    expect(capped.sessions_billed).toBe(12);
    expect(capped.amount).toBe(100);
  });

  it('without a schedule the full month is billed', () => {
    const l = line({ package: 'Start', start: '2026-09-14' })!;
    expect(l.amount).toBe(273);
    expect(l.sessions_billed).toBe(0);
    expect(l.sessions_in_month).toBe(0);
    expect(l.flags).toEqual([]);
    expect(
      line({ package: 'Start', start: '2026-09-14', schedule: [] })!.amount,
    ).toBe(273);
  });

  it('an unpriced package is shown at $0 and flagged', () => {
    const l = line({ package: 'Custom', start: '2026-05-01' })!;
    expect(l.amount).toBe(0);
    expect(l.net).toBe(0);
    expect(l.flags).toEqual(['unpriced']);
    expect(line({ package: 'Gone', start: '2026-05-01' })!.flags).toEqual([
      'unpriced',
    ]);
  });

  it('a Custom package uses its own price', () => {
    const l = line({
      package: 'Custom',
      custom_monthly_cost: 410.4,
      custom_sessions_per_week: 2,
      custom_session_length_min: 45,
      start: '2026-05-01',
      schedule: WED_FRI,
    })!;
    expect(l.monthly_price).toBe(410.4);
    expect(l.rate).toBe(47.36);
    expect(l.flags).toEqual([]);
  });

  it('a price override replaces the package price and its rate', () => {
    const l = line({
      package: 'Succeed',
      start: '2026-09-11',
      schedule: WED_FRI,
      price_override: 410.4,
    })!;
    expect(l.monthly_price).toBe(410.4);
    expect(l.rate).toBe(47.36);
    expect(l.sessions_billed).toBe(6);
    expect(l.amount).toBe(284.16);
    expect(l.flags).toEqual(['prorated_start', 'price_override']);
  });

  it('a $0 override is honoured and junk overrides are ignored', () => {
    const zero = line({
      package: 'Start',
      start: '2026-05-01',
      schedule: MONDAY,
      price_override: 0,
    })!;
    expect(zero.amount).toBe(0);
    expect(zero.flags).toEqual(['price_override']);
    for (const bad of [-1, NaN, Infinity, null, '5' as unknown as number]) {
      const l = line({
        package: 'Start',
        start: '2026-05-01',
        schedule: MONDAY,
        price_override: bad,
      })!;
      expect(l.amount).toBe(273);
      expect(l.flags).toEqual([]);
    }
  });

  describe('first-week sessions', () => {
    it('no one-off session: 6 of 9', () => {
      const l = line({
        package: 'Succeed',
        start: '2026-09-11',
        schedule: WED_FRI,
      })!;
      expect(l.sessions_billed).toBe(6);
      expect(l.sessions_in_month).toBe(9);
      expect(l.rate).toBe(52.62);
      expect(l.amount).toBe(315.72);
    });

    it('a one-off session counts toward proration', () => {
      const l = line({
        package: 'Succeed',
        start: '2026-09-11',
        schedule: WED_FRI,
        first_week_sessions: [
          { date: '2026-09-12', start_time: '10:00', end_time: '10:45' },
        ],
      })!;
      expect(l.sessions_billed).toBe(7);
      expect(l.amount).toBe(368.34);
      expect(l.flags).toEqual(['prorated_start']);
    });

    it('reaching the full count bills the full month', () => {
      const l = line({
        package: 'Succeed',
        start: '2026-09-04',
        schedule: WED_FRI,
        first_week_sessions: [
          { date: '2026-09-05', start_time: '10:00', end_time: '10:45' },
        ],
      })!;
      expect(l.sessions_billed).toBe(9);
      expect(l.amount).toBe(456);
      expect(l.flags).toEqual([]);
    });

    it('ignores one-off sessions outside the billed days', () => {
      const l = line({
        package: 'Succeed',
        start: '2026-09-11',
        end: '2026-09-20',
        schedule: WED_FRI,
        first_week_sessions: [
          { date: '2026-09-10', start_time: '10:00', end_time: '10:45' },
          { date: '2026-09-11', start_time: '10:00', end_time: '10:45' },
          { date: '2026-09-20', start_time: '10:00', end_time: '10:45' },
          { date: '2026-09-21', start_time: '10:00', end_time: '10:45' },
          { date: '2026-08-30', start_time: '10:00', end_time: '10:45' },
          null as never,
          { date: 5 as unknown as string, start_time: '', end_time: '' },
        ],
      })!;
      // Regular: Fri 11, Wed 16, Fri 18 = 3; one-offs on the 11th and 20th.
      expect(l.sessions_billed).toBe(5);
    });
  });

  describe('student discount', () => {
    it('takes the percent off the line', () => {
      const l = line({
        package: 'Succeed',
        start: '2026-05-01',
        schedule: WED_FRI,
        discount_percent: 10,
      })!;
      expect(l.amount).toBe(456);
      expect(l.discount_percent).toBe(10);
      expect(l.discount_amount).toBe(45.6);
      expect(l.net).toBe(410.4);
      expect(l.flags).toEqual(['discount']);
    });

    it('caps at 100 percent and ignores junk', () => {
      const l = line({
        package: 'Start',
        start: '2026-05-01',
        schedule: MONDAY,
        discount_percent: 150,
      })!;
      expect(l.discount_percent).toBe(100);
      expect(l.net).toBe(0);
      for (const bad of [
        0,
        -5,
        NaN,
        Infinity,
        null,
        '10' as unknown as number,
      ]) {
        const plain = line({
          package: 'Start',
          start: '2026-05-01',
          schedule: MONDAY,
          discount_percent: bad,
        })!;
        expect(plain.net).toBe(273);
        expect(plain.discount_percent).toBe(0);
        expect(plain.flags).toEqual([]);
      }
    });

    it('a discount on a $0 line is not flagged', () => {
      const l = line({
        package: 'Start',
        start: '2026-09-29',
        schedule: MONDAY,
        discount_percent: 10,
      })!;
      expect(l.discount_amount).toBe(0);
      expect(l.discount_percent).toBe(0);
      expect(l.flags).toEqual(['prorated_start']);
    });
  });

  it('a missing student name becomes blank', () => {
    const l = segmentLine(
      { package: 'Start', schedule: MONDAY },
      { id: 's-1', name: undefined as unknown as string },
      Y,
      SEP,
      catalog,
    )!;
    expect(l.student_name).toBe('');
    expect(l.from).toBe('2026-09-01');
  });
});

describe('studentLines', () => {
  it('a package change month has one line per segment', () => {
    const lines = studentLines(
      student({
        pending_changes: [
          { package: 'Succeed', effective: '2026-09-14', schedule: WED_FRI },
        ],
      }),
      Y,
      SEP,
      catalog,
    );
    expect(lines).toHaveLength(2);
    // Old: Monday the 7th only. New: Wed 16, 23, 30 + Fri 18, 25.
    expect(lines[0]).toEqual(
      expect.objectContaining({
        package: 'Start',
        to: '2026-09-13',
        sessions_billed: 1,
        amount: 63,
        flags: ['package_change'],
      }),
    );
    expect(lines[1]).toEqual(
      expect.objectContaining({
        package: 'Succeed',
        from: '2026-09-14',
        sessions_billed: 5,
        amount: 263.1,
        flags: ['package_change'],
      }),
    );
  });

  it('only the outer boundaries keep their prorated flags', () => {
    const lines = studentLines(
      student({
        package_start_date: '2026-09-08T00:00:00',
        service_end_date: '2026-09-24',
        pending_changes: [
          { package: 'Succeed', effective: '2026-09-14', schedule: WED_FRI },
        ],
      }),
      Y,
      SEP,
      catalog,
    );
    expect(lines[0].flags).toEqual(['prorated_start', 'package_change']);
    expect(lines[1].flags).toEqual(['prorated_end', 'package_change']);
  });

  it('a single line keeps its flags untouched', () => {
    const lines = studentLines(
      student({ package_start_date: '2026-09-14T00:00:00' }),
      Y,
      SEP,
      catalog,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].flags).toEqual(['prorated_start']);
  });

  it('a package change on the 1st never pulls the old package into the next month', () => {
    // Service began in May: neither service edge is near September, so the
    // Aug 30–Sep 5 week (a September week) changes nothing here.
    const s = student({
      package: 'Succeed',
      package_start_date: '2026-09-01T00:00:00',
      schedule: WED_FRI,
      package_history: [
        {
          package: 'Start',
          start: '2026-05-01',
          end: '2026-08-31',
          schedule: MONDAY,
        },
      ],
    });
    expect(studentLines(s, Y, 7, catalog)).toEqual([
      expect.objectContaining({
        package: 'Start',
        from: '2026-08-01',
        to: '2026-08-31',
        amount: 273,
        flags: [],
      }),
    ]);
    expect(studentLines(s, Y, SEP, catalog)).toEqual([
      expect.objectContaining({
        package: 'Succeed',
        from: '2026-09-01',
        to: '2026-09-30',
        amount: 456,
        flags: [],
      }),
    ]);
  });

  it('history keeps a past month on its old package', () => {
    const s = student({
      package: 'Succeed',
      package_start_date: '2026-09-01T00:00:00',
      schedule: WED_FRI,
      package_history: [
        {
          package: 'Start',
          start: '2026-05-01',
          end: '2026-08-31',
          schedule: MONDAY,
        },
      ],
    });
    const august = studentLines(s, Y, 7, catalog);
    expect(august).toHaveLength(1);
    expect(august[0]).toEqual(
      expect.objectContaining({ package: 'Start', amount: 273, flags: [] }),
    );
    expect(studentLines(s, Y, SEP, catalog)[0].package).toBe('Succeed');
  });

  describe('legacy mid-month change', () => {
    const rj = student({
      name: 'Robbie',
      package: 'Custom',
      custom_monthly_cost: 410.4,
      custom_sessions_per_week: 2,
      custom_session_length_min: 45,
      package_start_date: '2026-09-14T00:00:00',
      mid_month_change_period: '2026-09',
      mid_month_prior_charge: 189,
      schedule: [
        { weekday: 'MONDAY', start_time: '10:00', end_time: '10:45' },
        { weekday: 'SATURDAY', start_time: '10:00', end_time: '10:45' },
      ],
    });

    it('matches the September amount already billed ($425.80)', () => {
      const lines = studentLines(rj, Y, SEP, catalog);
      expect(lines).toHaveLength(2);
      expect(lines[0]).toEqual(
        expect.objectContaining({
          kind: 'prior_package',
          package: 'Previous package',
          from: '2026-09-01',
          to: '2026-09-13',
          amount: 189,
          net: 189,
          flags: ['package_change'],
        }),
      );
      expect(lines[1]).toEqual(
        expect.objectContaining({
          kind: 'package',
          sessions_billed: 5,
          rate: 47.36,
          amount: 236.8,
          flags: ['package_change'],
        }),
      );
      expect(statementFor([rj]).total).toBe(425.8);
    });

    it('applies to its own month only', () => {
      const october = studentLines(rj, Y, 9, catalog);
      expect(october).toHaveLength(1);
      expect(october[0].amount).toBe(410.4);
    });

    it('needs both the period and a charge', () => {
      expect(
        studentLines({ ...rj, mid_month_prior_charge: 0 }, Y, SEP, catalog),
      ).toHaveLength(1);
      expect(
        studentLines(
          { ...rj, mid_month_prior_charge: undefined },
          Y,
          SEP,
          catalog,
        ),
      ).toHaveLength(1);
    });

    it('a change on the 1st keeps the prior line on the 1st', () => {
      const lines = studentLines(
        { ...rj, package_start_date: '2026-09-01T00:00:00' },
        Y,
        SEP,
        catalog,
      );
      expect(lines[0].to).toBe('2026-09-01');
      const noStart = studentLines(
        { ...rj, package_start_date: undefined },
        Y,
        SEP,
        catalog,
      );
      expect(noStart[0].to).toBe('2026-09-01');
    });

    it('takes the student discount and rounds the stored charge', () => {
      const lines = studentLines(
        {
          ...rj,
          name: undefined as unknown as string,
          mid_month_prior_charge: 189.004,
          discount_percent: 10,
        },
        Y,
        SEP,
        catalog,
      );
      expect(lines[0].student_name).toBe('');
      expect(lines[0].amount).toBe(189);
      expect(lines[0].discount_amount).toBe(18.9);
      expect(lines[0].net).toBe(170.1);
      expect(lines[0].flags).toEqual(['discount', 'package_change']);
    });
  });
});

describe('splitKindOf', () => {
  const l = (overrides: Partial<StatementLine>): StatementLine =>
    ({
      from: '2026-09-01',
      to: '2026-09-30',
      flags: [],
      ...overrides,
    }) as StatementLine;

  it('no lines or a full month split evenly', () => {
    expect(splitKindOf([], Y, SEP)).toBe('split');
    expect(splitKindOf([l({})], Y, SEP)).toBe('split');
  });

  it('a prorated start on or after the 15th lands on the 15th', () => {
    expect(
      splitKindOf(
        [l({ from: '2026-09-15', flags: ['prorated_start'] })],
        Y,
        SEP,
      ),
    ).toBe('fifteenth');
    expect(
      splitKindOf(
        [l({ from: '2026-09-14', flags: ['prorated_start'] })],
        Y,
        SEP,
      ),
    ).toBe('split');
    // A full month that merely starts late is not prorated.
    expect(splitKindOf([l({ from: '2026-09-15' })], Y, SEP)).toBe('split');
  });

  it('a prorated ending before the 15th lands on the 1st', () => {
    expect(
      splitKindOf([l({ to: '2026-09-14', flags: ['prorated_end'] })], Y, SEP),
    ).toBe('first');
    expect(
      splitKindOf([l({ to: '2026-09-15', flags: ['prorated_end'] })], Y, SEP),
    ).toBe('split');
    expect(splitKindOf([l({ to: '2026-09-14' })], Y, SEP)).toBe('split');
  });

  it('compares with the statement month, not the day number', () => {
    // A December line that starts Nov 29 (a December week) is before Dec 15.
    expect(
      splitKindOf(
        [l({ from: '2026-11-29', to: '2026-12-01', flags: ['prorated_end'] })],
        Y,
        11,
      ),
    ).toBe('first');
    expect(
      splitKindOf(
        [l({ from: '2026-11-29', flags: ['prorated_start'] })],
        Y,
        11,
      ),
    ).toBe('split');
  });

  it('reads the first line for starts and the last for endings', () => {
    expect(
      splitKindOf(
        [
          l({ from: '2026-09-02', flags: ['prorated_start'] }),
          l({ from: '2026-09-20', to: '2026-09-30' }),
        ],
        Y,
        SEP,
      ),
    ).toBe('split');
    expect(
      splitKindOf(
        [
          l({ to: '2026-09-05' }),
          l({ from: '2026-09-06', to: '2026-09-10', flags: ['prorated_end'] }),
        ],
        Y,
        SEP,
      ),
    ).toBe('first');
    expect(
      splitKindOf(
        [
          l({ to: '2026-09-05', flags: ['prorated_end'] }),
          l({ from: '2026-09-06' }),
        ],
        Y,
        SEP,
      ),
    ).toBe('split');
  });
});

describe('isBillableInMonth', () => {
  it('needs a contact and an enrollment', () => {
    expect(isBillableInMonth(student(), Y, SEP)).toBe(true);
    expect(isBillableInMonth(student({ contact_id: '' }), Y, SEP)).toBe(false);
    expect(isBillableInMonth(student({ package: '' }), Y, SEP)).toBe(false);
    expect(
      isBillableInMonth(student({ package: '', btc_and_me: true }), Y, SEP),
    ).toBe(true);
  });

  it('without an end date only Active students bill', () => {
    expect(isBillableInMonth(student({ status: 'Past Student' }), Y, SEP)).toBe(
      false,
    );
    expect(isBillableInMonth(student({ status: 'Onboarding' }), Y, SEP)).toBe(
      false,
    );
  });

  it('an end date keeps a departed student on the months served', () => {
    const past = student({
      status: 'Past Student',
      service_end_date: '2026-09-18',
    });
    expect(isBillableInMonth(past, Y, 7)).toBe(true);
    expect(isBillableInMonth(past, Y, SEP)).toBe(true);
    expect(isBillableInMonth(past, Y, 9)).toBe(false);
    expect(
      isBillableInMonth(
        student({ status: 'Past Student', service_end_date: '2026-09-01' }),
        Y,
        SEP,
      ),
    ).toBe(true);
    // Still Active but already past the end date: not billable.
    expect(
      isBillableInMonth(student({ service_end_date: '2026-08-28' }), Y, SEP),
    ).toBe(false);
  });

  it('an end whose week belongs to the next month keeps the student on that month', () => {
    // Mon Aug 31 sits in the Aug 30–Sep 5 week, a September week.
    const ending = student({ service_end_date: '2026-08-31' });
    expect(isBillableInMonth(ending, Y, 7)).toBe(true);
    expect(isBillableInMonth(ending, Y, SEP)).toBe(true);
    expect(isBillableInMonth(ending, Y, 9)).toBe(false);
    // Mon Nov 30 sits in the Nov 29–Dec 5 week, a December week.
    const nov = student({ service_end_date: '2026-11-30' });
    expect(isBillableInMonth(nov, Y, 10)).toBe(true);
    expect(isBillableInMonth(nov, Y, 11)).toBe(true);
    expect(isBillableInMonth(nov, 2027, 0)).toBe(false);
  });
});

describe('studentNeedsAttention', () => {
  it('flags what cannot be priced or prorated', () => {
    expect(studentNeedsAttention(student(), catalog)).toBe(false);
    expect(studentNeedsAttention(student({ package: 'Custom' }), catalog)).toBe(
      true,
    );
    expect(
      studentNeedsAttention(
        student({ package_start_date: undefined }),
        catalog,
      ),
    ).toBe(true);
    expect(
      studentNeedsAttention(student({ schedule: undefined }), catalog),
    ).toBe(true);
    expect(studentNeedsAttention(student({ schedule: [] }), catalog)).toBe(
      true,
    );
  });

  it('flags a schedule whose slot count differs from the package', () => {
    // Succeed is 2 a week: one slot (a change applied without a schedule) or
    // three slots are both wrong; two are right.
    expect(
      studentNeedsAttention(
        student({ package: 'Succeed', schedule: MONDAY }),
        catalog,
      ),
    ).toBe(true);
    expect(
      studentNeedsAttention(
        student({ package: 'Succeed', schedule: [...WED_FRI, ...MONDAY] }),
        catalog,
      ),
    ).toBe(true);
    expect(
      studentNeedsAttention(
        student({ package: 'Succeed', schedule: WED_FRI }),
        catalog,
      ),
    ).toBe(false);
    expect(
      studentNeedsAttention(
        student({
          package: 'Custom',
          custom_monthly_cost: 500,
          custom_sessions_per_week: 2,
          custom_session_length_min: 60,
          schedule: WED_FRI,
        }),
        catalog,
      ),
    ).toBe(false);
  });
});

describe('buildStatement', () => {
  it('a monthly family owes the total on the 1st', () => {
    expect(statementFor([student()])).toEqual({
      contact_id: 'c-1',
      contact_name: 'Robin Reed',
      month: '2026-09',
      cycle: 'monthly',
      lines: [expect.objectContaining({ student_name: 'Pat', amount: 273 })],
      package_gross: 273,
      package_subtotal: 273,
      sibling_discount_percent: 0,
      sibling_discount_amount: 0,
      group_fee: 0,
      group_students: [],
      total: 273,
      dues: [
        {
          day: 1,
          period_start: '2026-09-01',
          derived: 273,
          override: null,
          amount: 273,
          paid: false,
        },
      ],
      total_due: 273,
      flags: [],
      needs_attention: false,
    });
  });

  it('returns null when nobody is billable', () => {
    expect(buildStatement(contact(), [], [], Y, SEP, catalog)).toBeNull();
    expect(
      buildStatement(
        contact(),
        [student({ contact_id: 'c-2' })],
        [],
        Y,
        SEP,
        catalog,
      ),
    ).toBeNull();
    expect(
      buildStatement(
        contact(),
        [student({ status: 'Past Student' })],
        [],
        Y,
        SEP,
        catalog,
      ),
    ).toBeNull();
  });

  it('returns null when the month bills nothing', () => {
    // Mon Oct 5 is in the Oct 4–10 week: nothing of it is September's.
    expect(
      buildStatement(
        contact(),
        [student({ package_start_date: '2026-10-05T00:00:00' })],
        [],
        Y,
        SEP,
        catalog,
      ),
    ).toBeNull();
  });

  it("a start inside September's last week bills that week on September, then October in full (client example)", () => {
    // Thu Oct 1 2026: the Sept 27–Oct 3 week has 4 days in September.
    const starter = student({
      package: 'Succeed',
      package_start_date: '2026-10-01T00:00:00',
      schedule: WED_FRI,
    });
    const sept = statementFor([starter]);
    expect(sept.lines).toEqual([
      expect.objectContaining({
        package: 'Succeed',
        from: '2026-10-01',
        to: '2026-10-03',
        sessions_billed: 1, // Fri Oct 2
        sessions_in_month: 10,
        rate: 52.62,
        amount: 52.62,
        flags: ['prorated_start'],
      }),
    ]);
    expect(sept.total).toBe(52.62);
    const oct = statementFor([starter], contact(), [], 9);
    expect(oct.lines).toEqual([
      expect.objectContaining({
        from: '2026-10-04',
        to: '2026-10-31',
        sessions_billed: 8,
        sessions_in_month: 8,
        amount: 456,
        flags: [],
      }),
    ]);
    expect(oct.total).toBe(456);
  });

  it('an end inside a week owned by the next month bills that week there; the month before is full', () => {
    // Tue Dec 1 2026: the Nov 29–Dec 5 week has 5 days in December.
    const leaver = student({
      status: 'Past Student',
      service_end_date: '2026-12-01',
    });
    const nov = statementFor([leaver], contact(), [], 10);
    expect(nov.lines).toEqual([
      expect.objectContaining({
        from: '2026-11-01',
        to: '2026-11-28',
        sessions_billed: 4,
        sessions_in_month: 4,
        amount: 273,
        flags: [],
      }),
    ]);
    const dec = statementFor([leaver], contact(), [], 11);
    expect(dec.lines).toEqual([
      expect.objectContaining({
        from: '2026-11-29',
        to: '2026-12-01',
        sessions_billed: 1, // Mon Nov 30
        amount: 63,
        flags: ['prorated_end'],
      }),
    ]);
    expect(dec.total).toBe(63);
    expect(dec.dues.map((d) => d.amount)).toEqual([63]);
  });

  it('a semi-monthly family with a last week in the previous month pays it on the 1st', () => {
    const leaver = student({
      status: 'Past Student',
      service_end_date: '2026-12-01',
    });
    const dec = statementFor(
      [leaver],
      contact({ billing_cycle: 'semi_monthly' }),
      [],
      11,
    );
    expect(dec.dues.map((d) => [d.day, d.amount])).toEqual([
      [1, 63],
      [15, 0],
    ]);
  });

  it('an unpriced family still gets a $0 statement that needs attention', () => {
    const s = statementFor([student({ package: 'Custom' })]);
    expect(s.total).toBe(0);
    expect(s.flags).toEqual(['unpriced', 'no_charge']);
    expect(s.needs_attention).toBe(true);
  });

  it('a family on a $0 (ghost) package gets a $0 statement flagged no charge', () => {
    const s = statementFor([student({ package: 'Ghost' })]);
    expect(s.lines).toEqual([
      expect.objectContaining({
        student_name: 'Pat',
        package: 'Ghost',
        amount: 0,
        net: 0,
        flags: [],
      }),
    ]);
    expect(s.package_gross).toBe(0);
    expect(s.total).toBe(0);
    expect(s.dues).toEqual([
      expect.objectContaining({ day: 1, derived: 0, amount: 0, paid: false }),
    ]);
    expect(s.total_due).toBe(0);
    expect(s.flags).toEqual(['no_charge']);
    expect(s.needs_attention).toBe(false);
  });

  it('a ghost sibling adds a $0 line to a paying family, with no no-charge flag', () => {
    const s = statementFor([
      student(),
      student({ id: 's-2', name: 'Sam', package: 'Ghost' }),
    ]);
    expect(s.lines.map((l) => [l.student_name, l.amount])).toEqual([
      ['Pat', 273],
      ['Sam', 0],
    ]);
    expect(s.total).toBe(273);
    expect(s.flags).toEqual([]);
  });

  it('a semi-monthly ghost family owes $0 on both dates', () => {
    const s = statementFor(
      [student({ package: 'Ghost' })],
      contact({ billing_cycle: 'semi_monthly' }),
    );
    expect(s.dues.map((d) => [d.day, d.amount])).toEqual([
      [1, 0],
      [15, 0],
    ]);
    expect(s.flags).toEqual(['no_charge']);
  });

  it('a fully discounted family still gets a statement', () => {
    const s = statementFor([student({ discount_percent: 100 })]);
    expect(s.package_gross).toBe(273);
    expect(s.total).toBe(0);
  });

  it('trims a partial contact name', () => {
    expect(
      statementFor([student()], contact({ last_name: undefined })).contact_name,
    ).toBe('Robin');
    expect(
      statementFor([student()], contact({ first_name: undefined }))
        .contact_name,
    ).toBe('Reed');
  });

  it('applies the student discount, then the sibling discount', () => {
    const family = [
      student({
        id: 's-1',
        package: 'Succeed',
        schedule: WED_FRI,
        discount_percent: 10,
      }),
      student({ id: 's-2', name: 'Sam' }),
      student({ id: 's-3', name: 'Sky' }),
    ];
    const s = statementFor(family, contact({ sibling_discount: 5 }));
    expect(s.package_gross).toBe(1002);
    // 410.40 + 273 + 273
    expect(s.package_subtotal).toBe(956.4);
    expect(s.sibling_discount_percent).toBe(5);
    expect(s.sibling_discount_amount).toBe(47.82);
    expect(s.total).toBe(908.58);
    expect(s.flags).toEqual(['discount']);
  });

  it('one student: $456 less 10% less 5% sibling is $389.88', () => {
    const family = [
      student({
        package: 'Succeed',
        schedule: WED_FRI,
        discount_percent: 10,
        price_override: undefined,
      }),
      student({ id: 's-2', package_start_date: '2026-12-01T00:00:00' }),
      student({ id: 's-3', package_start_date: '2026-12-01T00:00:00' }),
    ];
    const s = statementFor(family, contact({ sibling_discount: 5 }));
    expect(s.total).toBe(389.88);
  });

  it('the sibling discount needs three packaged students', () => {
    const two = statementFor(
      [student(), student({ id: 's-2' })],
      contact({ sibling_discount: 5 }),
    );
    expect(two.sibling_discount_amount).toBe(0);
    expect(two.sibling_discount_percent).toBe(0);
    expect(two.total).toBe(546);
    // A group-only student never counts toward the threshold.
    const withGroup = statementFor(
      [
        student(),
        student({ id: 's-2' }),
        student({ id: 's-3', package: '', btc_and_me: true }),
      ],
      contact({ sibling_discount: 5 }),
    );
    expect(withGroup.sibling_discount_amount).toBe(0);
    expect(withGroup.total).toBe(621);
  });

  it('the group fee is flat and never discounted', () => {
    const s = statementFor([
      student({ btc_and_me: true, discount_percent: 50 }),
      student({ id: 's-2', name: 'Sam', package: '', btc_and_me: true }),
    ]);
    expect(s.group_fee).toBe(150);
    expect(s.group_students).toEqual(['Pat', 'Sam']);
    expect(s.package_subtotal).toBe(136.5);
    expect(s.total).toBe(286.5);
  });

  it('a group-only family owes just the fee', () => {
    const s = statementFor([
      student({
        package: '',
        btc_and_me: true,
        name: undefined as unknown as string,
      }),
    ]);
    expect(s.lines).toEqual([]);
    expect(s.group_students).toEqual(['']);
    expect(s.total).toBe(75);
    expect(s.dues.map((d) => d.amount)).toEqual([75]);
  });

  it('a departed student stays on the final month, prorated', () => {
    const s = statementFor([
      student({ status: 'Past Student', service_end_date: '2026-09-18' }),
    ]);
    expect(s.total).toBe(126);
    expect(s.flags).toEqual(['prorated_end']);
  });

  it('flags a student that needs attention', () => {
    expect(statementFor([student({ schedule: [] })]).needs_attention).toBe(
      true,
    );
    expect(
      statementFor([
        student(),
        student({ id: 's-2', package: '', btc_and_me: true }),
      ]).needs_attention,
    ).toBe(false);
  });

  it('collects each flag once', () => {
    const s = statementFor([
      student({ package_start_date: '2026-09-14T00:00:00' }),
      student({ id: 's-2', package_start_date: '2026-09-21T00:00:00' }),
    ]);
    expect(s.flags).toEqual(['prorated_start']);
  });

  describe('semi-monthly', () => {
    const semi = contact({ billing_cycle: 'semi_monthly' });
    const dues = (students: Student[], c: Contact = semi) =>
      statementFor(students, c).dues.map((d) => [d.day, d.derived]);

    it('a full month splits evenly, odd pennies on the 15th', () => {
      expect(dues([student()])).toEqual([
        [1, 136.5],
        [15, 136.5],
      ]);
      expect(dues([student({ price_override: 100.01 })])).toEqual([
        [1, 50.01],
        [15, 50],
      ]);
      expect(statementFor([student()], semi).cycle).toBe('semi_monthly');
    });

    it('treats the legacy biweekly cycle as semi-monthly', () => {
      expect(
        dues([student()], contact({ billing_cycle: 'biweekly' })),
      ).toHaveLength(2);
    });

    it('a prorated start before the 15th splits evenly', () => {
      expect(
        dues([student({ package_start_date: '2026-09-14T00:00:00' })]),
      ).toEqual([
        [1, 94.5],
        [15, 94.5],
      ]);
    });

    it('a prorated start on or after the 15th lands on the 15th', () => {
      expect(
        dues([student({ package_start_date: '2026-09-15T00:00:00' })]),
      ).toEqual([
        [1, 0],
        [15, 126],
      ]);
    });

    it('a prorated ending before the 15th lands on the 1st', () => {
      expect(dues([student({ service_end_date: '2026-09-14' })])).toEqual([
        [1, 126],
        [15, 0],
      ]);
    });

    it('a prorated ending on or after the 15th splits evenly', () => {
      expect(dues([student({ service_end_date: '2026-09-18' })])).toEqual([
        [1, 63],
        [15, 63],
      ]);
    });

    it('mixes students and puts the group fee on the 1st', () => {
      expect(
        dues([
          student({ btc_and_me: true }),
          student({ id: 's-2', package_start_date: '2026-09-15T00:00:00' }),
        ]),
      ).toEqual([
        [1, 211.5],
        [15, 262.5],
      ]);
    });

    it('discounts the month total before the split', () => {
      const family = [
        student({ id: 's-1' }),
        student({ id: 's-2' }),
        student({ id: 's-3', package_start_date: '2026-09-15T00:00:00' }),
      ];
      const s = statementFor(
        family,
        contact({ billing_cycle: 'semi_monthly', sibling_discount: 10 }),
      );
      // Subtotal 273 + 273 + 126 = 672; less 10% = 604.80.
      expect(s.total).toBe(604.8);
      // The 1st carries 273 of 672 of the discounted total.
      expect(s.dues.map((d) => d.derived)).toEqual([245.7, 359.1]);
    });

    it('a group-only family owes the fee on the 1st and $0 on the 15th', () => {
      expect(dues([student({ package: '', btc_and_me: true })])).toEqual([
        [1, 75],
        [15, 0],
      ]);
    });
  });

  describe('a student due on the 15th (monthly families, client 2026-11-09)', () => {
    const dueDays = (students: Student[], c: Contact = contact()) =>
      statementFor(students, c).dues.map((d) => [d.day, d.derived]);
    const onFifteenth = { id: 's-2', name: 'Sam', billing_due_day: 15 };

    it("splits the family: one child's month on the 1st, the other's on the 15th", () => {
      const s = statementFor([student(), student(onFifteenth)]);
      expect(s.cycle).toBe('monthly');
      expect(s.dues.map((d) => [d.day, d.period_start, d.derived])).toEqual([
        [1, '2026-09-01', 273],
        [15, '2026-09-15', 273],
      ]);
      expect(s.total).toBe(546);
      expect(s.lines.map((l) => [l.student_name, l.due_day])).toEqual([
        ['Pat', undefined],
        ['Sam', 15],
      ]);
    });

    it('shares the sibling discount (three or more children) in proportion', () => {
      // 819 less 10% = 737.10: two children's share on the 1st, one on the 15th.
      expect(
        dueDays(
          [student(), student({ id: 's-3' }), student(onFifteenth)],
          contact({ sibling_discount: 10 }),
        ),
      ).toEqual([
        [1, 491.4],
        [15, 245.7],
      ]);
    });

    it('a family whose only student is on the 15th has a single due on the 15th', () => {
      expect(dueDays([student({ billing_due_day: 15 })])).toEqual([[15, 273]]);
    });

    it('keeps the BTC & Me fee on the 1st', () => {
      expect(
        dueDays([
          student({ id: 's-3', package: '', btc_and_me: true }),
          student(onFifteenth),
        ]),
      ).toEqual([
        [1, 75],
        [15, 273],
      ]);
    });

    it('a 15th student starting mid-month owes the prorated month on the 15th', () => {
      expect(
        dueDays([
          student(),
          student({
            ...onFifteenth,
            package_start_date: '2026-09-15T00:00:00',
          }),
        ]),
      ).toEqual([
        [1, 273],
        [15, 126],
      ]);
    });

    it('semi-monthly and weekly families ignore the due day', () => {
      const semi = statementFor(
        [student(), student(onFifteenth)],
        contact({ billing_cycle: 'semi_monthly' }),
      );
      expect(semi.dues.map((d) => [d.day, d.derived])).toEqual([
        [1, 273],
        [15, 273],
      ]);
      expect(semi.lines.every((l) => l.due_day === undefined)).toBe(true);
      const weekly = statementFor(
        [student(onFifteenth)],
        contact({ billing_cycle: 'weekly', billing_weekday: 'FRIDAY' }),
      );
      expect(weekly.lines.every((l) => l.due_day === undefined)).toBe(true);
      expect(
        weekly.dues.every(
          (d) => d.day !== 15 || d.period_start.endsWith('-15'),
        ),
      ).toBe(true);
    });

    it('every student on the 1st keeps the single due', () => {
      expect(
        dueDays([student({ billing_due_day: 1 }), student({ id: 's-2' })]),
      ).toEqual([[1, 546]]);
    });
  });

  describe('per-date records', () => {
    const semi = contact({ billing_cycle: 'semi_monthly' });
    const record = (overrides: Partial<BillingRecord>): BillingRecord => ({
      contact_id: 'c-1',
      period_start: '2026-09-01',
      cycle: 'semi_monthly',
      amount: 136.5,
      paid: false,
      ...overrides,
    });

    it('carries paid state, dates and invoice numbers', () => {
      const s = statementFor([student()], semi, [
        record({
          paid: true,
          paid_date: '2026-09-02T12:00:00.000Z',
          invoice_number: 'INV-7',
        }),
      ]);
      expect(s.dues[0]).toEqual({
        day: 1,
        period_start: '2026-09-01',
        derived: 136.5,
        override: null,
        amount: 136.5,
        paid: true,
        paid_date: '2026-09-02T12:00:00.000Z',
        invoice_number: 'INV-7',
      });
      expect(s.dues[1].paid).toBe(false);
      expect(s.dues[1]).not.toHaveProperty('paid_date');
      expect(s.dues[1]).not.toHaveProperty('invoice_number');
    });

    it('an override replaces that date only', () => {
      const s = statementFor([student()], semi, [
        record({ period_start: '2026-09-15', amount_override: 0 }),
      ]);
      expect(s.dues[1]).toEqual(
        expect.objectContaining({ derived: 136.5, override: 0, amount: 0 }),
      );
      expect(s.dues[0].amount).toBe(136.5);
      expect(s.total).toBe(273);
      expect(s.total_due).toBe(136.5);
    });

    it('ignores other families, other dates and junk overrides', () => {
      const s = statementFor([student()], contact(), [
        record({ contact_id: 'c-2', amount_override: 1, paid: true }),
        record({ period_start: '2026-09-15', amount_override: 1 }),
        record({
          period_start: '2026-08-01',
          amount_override: 1,
          paid: true,
        }),
      ]);
      expect(s.dues).toHaveLength(1);
      expect(s.dues[0].override).toBeNull();
      expect(s.dues[0].paid).toBe(false);
      const junk = statementFor([student()], contact(), [
        record({ amount_override: '5' as unknown as number }),
      ]);
      expect(junk.dues[0].override).toBeNull();
    });
  });
});

describe('weekly families', () => {
  const friday = contact({
    billing_cycle: 'weekly',
    billing_weekday: 'FRIDAY',
  });
  // Succeed: $456 a month, 2 a week → $105.23 a week, $52.62 a session.
  const weeklyStudent = (over: Partial<Student> = {}) =>
    student({ package: 'Succeed', schedule: WED_FRI, ...over });
  const dueList = (s: Statement) =>
    s.dues.map((d) => [d.period_start, d.amount]);

  it('cycleOf folds the legacy values and reads weekly', () => {
    expect(cycleOf('monthly')).toBe('monthly');
    expect(cycleOf('custom')).toBe('monthly');
    expect(cycleOf(undefined)).toBe('monthly');
    expect(cycleOf('semi_monthly')).toBe('semi_monthly');
    expect(cycleOf('biweekly')).toBe('semi_monthly');
    expect(cycleOf('weekly')).toBe('weekly');
  });

  it('bills a four-week month as four weekly dues on the chosen weekday', () => {
    const oct = statementFor([weeklyStudent()], friday, [], 9);
    expect(oct.cycle).toBe('weekly');
    expect(dueList(oct)).toEqual([
      ['2026-10-09', 105.23],
      ['2026-10-16', 105.23],
      ['2026-10-23', 105.23],
      ['2026-10-30', 105.23],
    ]);
    expect(oct.dues.map((d) => d.day)).toEqual([9, 16, 23, 30]);
    expect(oct.total).toBe(420.92);
    expect(oct.total_due).toBe(420.92);
    expect(oct.lines[0]).toEqual(
      expect.objectContaining({
        from: '2026-10-04',
        to: '2026-10-31',
        amount: 420.92,
        net: 420.92,
        monthly_price: 456,
        rate: 52.62,
        flags: [],
        weeks: [
          { week_start: '2026-10-04', sessions: 2, amount: 105.23 },
          { week_start: '2026-10-11', sessions: 2, amount: 105.23 },
          { week_start: '2026-10-18', sessions: 2, amount: 105.23 },
          { week_start: '2026-10-25', sessions: 2, amount: 105.23 },
        ],
      }),
    );
  });

  it('a five-week month has five dues, the last one dated in the next month', () => {
    const sept = statementFor([weeklyStudent()], friday);
    expect(dueList(sept)).toEqual([
      ['2026-09-04', 105.23],
      ['2026-09-11', 105.23],
      ['2026-09-18', 105.23],
      ['2026-09-25', 105.23],
      ['2026-10-02', 105.23],
    ]);
    expect(sept.total).toBe(526.15);
    expect(sept.lines[0].from).toBe('2026-08-30');
    expect(sept.lines[0].to).toBe('2026-10-03');
  });

  it('a partial first week bills per session, and empty weeks are left out', () => {
    // Thu Oct 1 start: only Fri Oct 2 falls in the Sept 27–Oct 3 week.
    const sept = statementFor(
      [weeklyStudent({ package_start_date: '2026-10-01T00:00:00' })],
      friday,
    );
    expect(dueList(sept)).toEqual([['2026-10-02', 52.62]]);
    expect(sept.lines[0].weeks).toEqual([
      { week_start: '2026-09-27', sessions: 1, amount: 52.62 },
    ]);
    expect(sept.flags).toEqual(['prorated_start']);
    // An end on Tue Nov 3: Nov 1–7 holds no Wed/Fri before it.
    const nov = statementFor(
      [
        weeklyStudent({
          status: 'Past Student',
          service_end_date: '2026-11-03',
        }),
      ],
      friday,
      [],
      10,
    );
    expect(dueList(nov)).toEqual([]);
    expect(nov.total).toBe(0);
  });

  it('splits a package-change week between the two packages', () => {
    // Start (Mon, $63 a week) until Oct 13, then Succeed (Wed/Fri) from Oct 14.
    const changer = student({
      package: 'Succeed',
      package_start_date: '2026-10-14T00:00:00',
      schedule: WED_FRI,
      package_history: [
        {
          package: 'Start',
          start: '2026-05-01',
          end: '2026-10-13',
          schedule: MONDAY,
        },
      ],
    });
    const oct = statementFor([changer], friday, [], 9);
    expect(dueList(oct)).toEqual([
      ['2026-10-09', 63],
      ['2026-10-16', 168.23],
      ['2026-10-23', 105.23],
      ['2026-10-30', 105.23],
    ]);
    expect(oct.total).toBe(441.69);
  });

  it('applies the student discount per week, the sibling discount in proportion, and the group fee on the first due', () => {
    const s = statementFor(
      [
        weeklyStudent({ discount_percent: 50 }),
        weeklyStudent({ id: 's-2', name: 'Sam' }),
        weeklyStudent({ id: 's-3', name: 'Kim', btc_and_me: true }),
      ],
      contact({ ...friday, sibling_discount: 10 }),
      [],
      9,
    );
    // Per week: 52.615 + 105.23 + 105.23 = 263.075, less 10% = 236.77.
    expect(dueList(s)).toEqual([
      ['2026-10-09', 311.77],
      ['2026-10-16', 236.77],
      ['2026-10-23', 236.77],
      ['2026-10-30', 236.77],
    ]);
    expect(s.group_fee).toBe(75);
    expect(s.sibling_discount_percent).toBe(10);
    expect(s.total).toBe(1022.08);
  });

  it('a ghost package keeps its weeks at $0, flagged no charge', () => {
    const s = statementFor(
      [student({ package: 'Ghost', schedule: MONDAY })],
      friday,
      [],
      9,
    );
    expect(dueList(s)).toEqual([
      ['2026-10-09', 0],
      ['2026-10-16', 0],
      ['2026-10-23', 0],
      ['2026-10-30', 0],
    ]);
    expect(s.flags).toEqual(['no_charge']);
  });

  it('a group-only weekly family owes the fee once, on the first week', () => {
    const s = statementFor(
      [student({ package: '', btc_and_me: true })],
      friday,
      [],
      9,
    );
    expect(dueList(s)).toEqual([['2026-10-09', 75]]);
  });

  it('without a weekday the dues fall on Saturday and the statement needs attention', () => {
    const s = statementFor(
      [weeklyStudent()],
      contact({ billing_cycle: 'weekly' }),
      [],
      9,
    );
    expect(s.dues.map((d) => d.period_start)).toEqual([
      '2026-10-10',
      '2026-10-17',
      '2026-10-24',
      '2026-10-31',
    ]);
    expect(s.needs_attention).toBe(true);
  });

  it('a payment record keyed on a weekly date is laid over its due', () => {
    const s = statementFor(
      [weeklyStudent()],
      friday,
      [
        {
          contact_id: 'c-1',
          period_start: '2026-10-16',
          paid: true,
          amount_override: 100,
        },
      ] as BillingRecord[],
      9,
    );
    expect(s.dues[1]).toEqual(
      expect.objectContaining({
        period_start: '2026-10-16',
        paid: true,
        override: 100,
        amount: 100,
      }),
    );
    expect(s.total_due).toBe(415.69);
  });

  it('a segment without a schedule bills the weekly price every week', () => {
    const s = statementFor([weeklyStudent({ schedule: [] })], friday, [], 9);
    expect(dueList(s).map(([, a]) => a)).toEqual([
      105.23, 105.23, 105.23, 105.23,
    ]);
    expect(s.needs_attention).toBe(true);
  });

  it('weeklyDues skips empty weeks and sorts by date', () => {
    const line = (
      weeks: { week_start: string; sessions: number; amount: number }[],
    ) => ({ amount: 100, net: 100, weeks }) as StatementLine;
    expect(
      weeklyDues(
        [
          line([
            { week_start: '2026-10-11', sessions: 2, amount: 50 },
            { week_start: '2026-10-04', sessions: 0, amount: 0 },
          ]),
          line([{ week_start: '2026-10-04', sessions: 1, amount: 25 }]),
        ],
        5,
        1,
        0,
        Y,
        9,
      ).map((d) => [d.period_start, d.amount]),
    ).toEqual([
      ['2026-10-09', 25],
      ['2026-10-16', 50],
    ]);
    expect(weeklyDues([line([])], 5, 1, 0, Y, 9)).toEqual([]);
    // A $0 line contributes nothing but keeps its weeks when they have sessions.
    expect(
      weeklyDues(
        [
          {
            amount: 0,
            net: 0,
            weeks: [{ week_start: '2026-10-04', sessions: 1, amount: 0 }],
          } as StatementLine,
        ],
        5,
        1,
        0,
        Y,
        9,
      ),
    ).toEqual([
      expect.objectContaining({
        period_start: '2026-10-09',
        amount: 0,
        day: 9,
      }),
    ]);
  });
});

describe('buildStatements', () => {
  it('returns one statement per billable family, sorted by name', () => {
    const contacts = [
      contact({ id: 'c-1', first_name: 'Zed', last_name: 'Young' }),
      contact({ id: 'c-2', first_name: 'Amy', last_name: 'Adams' }),
      contact({ id: 'c-3', first_name: 'No', last_name: 'Students' }),
      contact({ id: undefined, first_name: 'No', last_name: 'Id' }),
    ];
    const students = [
      student({ id: 's-1', contact_id: 'c-1' }),
      student({ id: 's-2', contact_id: 'c-2' }),
      student({ id: 's-3', contact_id: '' }),
      student({ id: 's-4', contact_id: 'c-9' }),
    ];
    const statements = buildStatements(contacts, students, [], Y, SEP, catalog);
    expect(statements.map((s) => s.contact_name)).toEqual([
      'Amy Adams',
      'Zed Young',
    ]);
  });

  it('skips a family that owes nothing', () => {
    expect(
      buildStatements(
        [contact()],
        [student({ status: 'Past Student' })],
        [],
        Y,
        SEP,
        catalog,
      ),
    ).toEqual([]);
  });
});

describe('applyRecords', () => {
  const record = (overrides: Partial<BillingRecord>): BillingRecord => ({
    contact_id: 'c-1',
    period_start: '2026-09-01',
    cycle: 'monthly',
    amount: 273,
    paid: false,
    ...overrides,
  });

  it('lays paid state and overrides over a stored statement without touching its amounts', () => {
    const frozen = {
      ...statementFor([student()]),
      frozen_at: '2026-10-01T06:00:00.000Z',
    };
    const merged = applyRecords(frozen, [
      record({
        paid: true,
        paid_date: '2026-10-03T12:00:00.000Z',
        invoice_number: 'INV-9',
        amount_override: 250,
      }),
    ]);
    expect(merged.dues).toEqual([
      {
        day: 1,
        period_start: '2026-09-01',
        derived: 273,
        override: 250,
        amount: 250,
        paid: true,
        paid_date: '2026-10-03T12:00:00.000Z',
        invoice_number: 'INV-9',
      },
    ]);
    expect(merged.total).toBe(273);
    expect(merged.total_due).toBe(250);
    expect(merged.frozen_at).toBe('2026-10-01T06:00:00.000Z');
    expect(merged.lines).toBe(frozen.lines);
    // The stored statement is never mutated.
    expect(frozen.dues[0].override).toBeNull();
    expect(frozen.total_due).toBe(273);
  });

  it('a record that was cleared or removed returns the due to its calculated amount', () => {
    const once = applyRecords(statementFor([student()]), [
      record({ amount_override: 0, paid: true }),
    ]);
    expect(once.total_due).toBe(0);
    const later = applyRecords(once, []);
    expect(later.dues[0]).toEqual({
      day: 1,
      period_start: '2026-09-01',
      derived: 273,
      override: null,
      amount: 273,
      paid: false,
    });
    expect(later.total_due).toBe(273);
  });

  it('re-rounds the total due', () => {
    const semi = statementFor(
      [student()],
      contact({ billing_cycle: 'semi_monthly' }),
    );
    const merged = applyRecords(semi, [
      record({ amount_override: 0.1 }),
      record({ period_start: '2026-09-15', amount_override: 0.2 }),
    ]);
    expect(merged.total_due).toBe(0.3);
  });
});

describe('buildLegacyStatement', () => {
  const FROZEN = '2026-09-28T12:00:00.000Z';
  const robin = { id: 'c-1', first_name: 'Robin', last_name: 'Reed' };
  const record = (overrides: Partial<BillingRecord>): BillingRecord => ({
    contact_id: 'c-1',
    period_start: '2026-07-01',
    cycle: 'monthly',
    amount: 362,
    paid: true,
    paid_date: '2026-07-02T12:00:00.000Z',
    ...overrides,
  });

  it('is built from the stored amounts alone, with no lines', () => {
    expect(
      buildLegacyStatement(robin, '2026-07', [record({})], FROZEN),
    ).toEqual({
      contact_id: 'c-1',
      contact_name: 'Robin Reed',
      month: '2026-07',
      cycle: 'monthly',
      lines: [],
      package_gross: 362,
      package_subtotal: 362,
      sibling_discount_percent: 0,
      sibling_discount_amount: 0,
      group_fee: 0,
      group_students: [],
      total: 362,
      dues: [
        {
          day: 1,
          period_start: '2026-07-01',
          derived: 362,
          override: null,
          amount: 362,
          paid: true,
          paid_date: '2026-07-02T12:00:00.000Z',
        },
      ],
      total_due: 362,
      flags: [],
      needs_attention: false,
      frozen_at: FROZEN,
      legacy: true,
    });
  });

  it('keeps both halves of a semi-monthly family in date order', () => {
    const s = buildLegacyStatement(
      robin,
      '2026-07',
      [
        record({
          period_start: '2026-07-15',
          cycle: 'semi_monthly',
          amount: 181.01,
          paid: false,
        }),
        record({ cycle: 'semi_monthly', amount: 181 }),
      ],
      FROZEN,
    )!;
    expect(s.cycle).toBe('semi_monthly');
    expect(s.dues.map((d) => [d.day, d.derived, d.paid])).toEqual([
      [1, 181, true],
      [15, 181.01, false],
    ]);
    expect(s.total).toBe(362.01);
  });

  it('treats the old biweekly cycle as semi-monthly', () => {
    expect(
      buildLegacyStatement(
        robin,
        '2026-07',
        [record({ cycle: 'biweekly' })],
        FROZEN,
      )!.cycle,
    ).toBe('semi_monthly');
  });

  it('keeps an override on top of the stored amount', () => {
    const s = buildLegacyStatement(
      robin,
      '2026-07',
      [record({ amount_override: 300 })],
      FROZEN,
    )!;
    expect(s.dues[0]).toEqual(
      expect.objectContaining({ derived: 362, override: 300, amount: 300 }),
    );
    expect(s.total).toBe(362);
    expect(s.total_due).toBe(300);
  });

  it('ignores other families, other months, locks and malformed rows', () => {
    const s = buildLegacyStatement(
      robin,
      '2026-07',
      [
        record({ contact_id: 'c-2' }),
        record({ period_start: '2026-08-01' }),
        record({ period_start: '2026-06-15' }),
        record({ period_start: '2026-07' }),
        record({ period_start: undefined as unknown as string }),
        record({ period_start: 'lock#auto-renew#2026-07' }),
        record({ amount: 100 }),
      ],
      FROZEN,
    )!;
    expect(s.dues).toHaveLength(1);
    expect(s.total).toBe(100);
  });

  it('is null when the family has no record that month', () => {
    expect(buildLegacyStatement(robin, '2026-07', [], FROZEN)).toBeNull();
    expect(
      buildLegacyStatement(
        robin,
        '2026-07',
        [record({ contact_id: 'c-2' })],
        FROZEN,
      ),
    ).toBeNull();
  });

  it('tolerates a missing amount and a partial name', () => {
    const s = buildLegacyStatement(
      {
        id: 'c-1',
        first_name: 'Robin',
        last_name: undefined as unknown as string,
      },
      '2026-07',
      [
        record({ amount: undefined as unknown as number }),
        record({ period_start: '2026-07-15', amount: 0.105 }),
      ],
      FROZEN,
    )!;
    expect(s.contact_name).toBe('Robin');
    expect(s.dues.map((d) => d.derived)).toEqual([0, 0.11]);
    expect(
      buildLegacyStatement(
        {
          id: 'c-1',
          first_name: undefined as unknown as string,
          last_name: 'Reed',
        },
        '2026-07',
        [record({})],
        FROZEN,
      )!.contact_name,
    ).toBe('Reed');
  });
});

describe('a bill divided between parents', () => {
  const dad = (over: Partial<Contact> = {}): Contact =>
    contact({
      id: 'c-2',
      first_name: 'Will',
      last_name: 'King',
      family_id: 'c-1',
      billing_shares: [{ from_month: '2026-09', kind: 'percent', value: 50 }],
      ...over,
    });
  const record = (over: Partial<BillingRecord>): BillingRecord =>
    ({
      contact_id: 'c-1',
      period_start: '2026-09-01',
      cycle: 'monthly',
      amount: 273,
      paid: false,
      ...over,
    }) as BillingRecord;
  const build = (records: BillingRecord[] = [], extra = dad(), month = SEP) =>
    buildStatements(
      [contact(), extra],
      [student()],
      records,
      Y,
      month,
      catalog,
    );

  it('is one statement for the family, with each payer’s part', () => {
    const [statement, ...rest] = build();
    expect(rest).toEqual([]);
    expect(statement.total_due).toBe(273);
    expect(statement.payers).toEqual([
      { contact_id: 'c-2', name: 'Will King', kind: 'percent', value: 50 },
    ]);
    expect(statement.dues[0]).toEqual(
      expect.objectContaining({
        amount: 273,
        paid: false,
        parts: [
          {
            contact_id: 'c-1',
            name: 'Robin Reed',
            primary: true,
            amount: 136.5,
            paid: false,
          },
          {
            contact_id: 'c-2',
            name: 'Will King',
            primary: false,
            amount: 136.5,
            paid: false,
          },
        ],
      }),
    );
  });

  it('without a share in force the statement is exactly what it was', () => {
    const [plain] = buildStatements(
      [contact()],
      [student()],
      [],
      Y,
      SEP,
      catalog,
    );
    expect(build([], dad({ billing_shares: undefined }))).toEqual([plain]);
    expect(
      build(
        [],
        dad({
          billing_shares: [
            { from_month: '2026-10', kind: 'percent', value: 50 },
          ],
        }),
      ),
    ).toEqual([plain]);
    expect('payers' in plain).toBe(false);
    expect('parts' in plain.dues[0]).toBe(false);
  });

  it('each part has its own payment, and the due is paid when all are', () => {
    const main = record({ paid: true, paid_date: '2026-09-02' });
    const extra = record({
      payer_id: 'c-2',
      amount: 136.5,
      paid: true,
      paid_date: '2026-09-03',
    });
    const paidOf = (records: BillingRecord[]) => {
      const due = build(records)[0].dues[0];
      return [due.paid, ...due.parts!.map((p) => p.paid_date ?? p.paid)];
    };
    expect(paidOf([main])).toEqual([false, '2026-09-02', false]);
    // The payer's row comes first: it must not be read as the family's own.
    expect(paidOf([extra])).toEqual([false, false, '2026-09-03']);
    expect(paidOf([extra, main])).toEqual([true, '2026-09-02', '2026-09-03']);
  });

  it('a payer’s row never stands in for the family’s record', () => {
    const [statement] = build(
      [record({ payer_id: 'c-2', paid: true, amount_override: 5 })],
      dad({ billing_shares: undefined }),
    );
    expect(statement.dues[0].paid).toBe(false);
    expect(statement.dues[0].override).toBeNull();
  });

  it('the override is the family’s amount and is what gets divided', () => {
    const [half] = build([record({ amount_override: 125.31 })]);
    expect(half.dues[0].parts!.map((p) => p.amount)).toEqual([62.66, 62.65]);
    const [free] = build([record({ amount_override: 0, paid: true })]);
    expect(free.dues[0].parts!.map((p) => p.amount)).toEqual([0, 0]);
    expect(free.dues[0].paid).toBe(true);
  });

  it('a parent who owes nothing does not hold the due open', () => {
    const [statement] = build(
      [record({ payer_id: 'c-2', paid: true })],
      dad({
        billing_shares: [
          { from_month: '2026-09', kind: 'percent', value: 100 },
        ],
      }),
    );
    expect(statement.dues[0].parts!.map((p) => p.amount)).toEqual([0, 273]);
    expect(statement.dues[0].paid).toBe(true);
  });

  it('a stored month keeps the split it was billed with', () => {
    const stored = JSON.parse(JSON.stringify(build()[0])) as Statement;
    const read = applyRecords(stored, [record({ amount_override: 100 })]);
    expect(read.dues[0].parts!.map((p) => p.amount)).toEqual([50, 50]);
    expect(read.payers).toEqual(stored.payers);
  });

  it('a legacy month is built from the family’s own records only', () => {
    const legacy = buildLegacyStatement(
      contact(),
      '2026-09',
      [record({ payer_id: 'c-2', amount: 10 }), record({ amount: 200 })],
      'x',
    )!;
    expect(legacy.dues.map((d) => d.amount)).toEqual([200]);
  });
});
