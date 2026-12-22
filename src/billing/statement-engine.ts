import {
  FirstWeekSession,
  ScheduleSlot,
  Student,
} from '../models/student.model';
import { Contact } from '../models/contact.model';
import { BillingRecord } from '../models/billing-record.model';
import { pendingChangesOf } from '../students/pending-changes';
import { STUDENT_STATUS } from '../students/student-status';
import { WEEKDAY_BY_JS_DAY } from '../sessions/session-builder';
import {
  PackageCatalog,
  perSessionCost,
  resolvePackageDef,
  round2,
  weeklyCost,
} from './package-config';
import { GROUP_MONTHLY_FEE, siblingDiscountedTotal } from './billing-amount';
import { dateKey, dayBefore, keyOf } from './eastern-time';
import { BillPayer, payersOf, splitAmounts } from './bill-split';
import { addDays, billingMonthOf, billingSpan, weekOf } from './billing-weeks';

export { dateKey, dayBefore, keyOf };

/**
 * Billing v2 statement engine (pure — no Nest deps). The single source of
 * truth for what a family owes in a month: the app displays what this
 * returns. A student's month is made of SERVICE SEGMENTS (a package, price
 * and weekly schedule between two dates) and every partial month — a start,
 * an ending or a package change — is priced by one rule:
 *
 *   a segment that covers every scheduled session of the month bills the
 *   full monthly price; any other segment bills per scheduled session,
 *   capped at the monthly price.
 *
 * "The month" is the calendar month, except at the two ends of a student's
 * service (client rule 2026-10-13): the Sunday–Saturday week holding the
 * service start, and the one holding the service end, belong entirely to the
 * month with most of their days (see billing-weeks.ts). A student starting
 * Thu Oct 1 has Oct 1–3 billed on September; one ending Tue Dec 1 has
 * Nov 29–Dec 1 billed on December. Package changes in between keep the
 * calendar month.
 *
 * Sessions are counted from the SCHEDULE, never from attendance.
 */

export type LineFlag =
  | 'prorated_start'
  | 'prorated_end'
  | 'package_change'
  | 'price_override'
  | 'discount'
  | 'unpriced'
  /** Statement-level: every line is $0 (a ghost package), nothing is owed. */
  | 'no_charge';

/** How a student's charge lands on a semi-monthly family's two due dates. */
export type SplitKind = 'split' | 'first' | 'fifteenth';

/** A package, price and schedule between two dates (both inclusive). */
export interface ServiceSegment {
  package: string;
  /** 'YYYY-MM-DD'; absent = open-ended (a legacy student with no start date). */
  start?: string;
  /** 'YYYY-MM-DD'; absent = still running. */
  end?: string;
  custom_monthly_cost?: number;
  custom_sessions_per_week?: number;
  custom_session_length_min?: number;
  price_override?: number | null;
  discount_percent?: number | null;
  schedule?: ScheduleSlot[];
  first_week_sessions?: FirstWeekSession[];
}

export interface StatementLine {
  student_id?: string;
  student_name: string;
  /** 'package' = a service segment; 'prior_package' = a legacy mid-month change portion. */
  kind: 'package' | 'prior_package';
  package: string;
  /** First and last billed day of the segment inside the month. */
  from: string;
  to: string;
  sessions_billed: number;
  sessions_in_month: number;
  /** Per-session rate of the effective monthly price. */
  rate: number;
  monthly_price: number;
  /** The charge before the student discount. */
  amount: number;
  discount_percent: number;
  discount_amount: number;
  /** The charge after the student discount. */
  net: number;
  flags: LineFlag[];
  /** Weekly families: the line's charge per Sunday–Saturday week. */
  weeks?: LineWeek[];
  /** Monthly families: 15 when this student's month is due on the 15th. */
  due_day?: 15;
}

/** One week of a weekly family's line. */
export interface LineWeek {
  /** The week's Sunday, 'YYYY-MM-DD'. */
  week_start: string;
  sessions: number;
  /** Per session, capped at the weekly price; the weekly price for a full week. */
  amount: number;
}

export type BillingCycle = 'monthly' | 'semi_monthly' | 'weekly';

/** The stored billing_cycle as the engine reads it (legacy values folded in). */
export function cycleOf(cycle: string | undefined | null): BillingCycle {
  if (cycle === 'semi_monthly' || cycle === 'biweekly') return 'semi_monthly';
  if (cycle === 'weekly') return 'weekly';
  return 'monthly';
}

/** One parent's part of a due, when the bill is divided. */
export interface DuePart {
  contact_id: string;
  name: string;
  /** The main parent: they pay what the others do not. */
  primary: boolean;
  amount: number;
  paid: boolean;
  paid_date?: string;
}

export interface StatementDue {
  day: number;
  /** 'YYYY-MM-DD' — the per-date billing record key. */
  period_start: string;
  /** What the engine calculated for this date. */
  derived: number;
  /** The admin's per-date override (0 = no charge); null when none. */
  override: number | null;
  /** The amount actually due: the override when set, else derived. */
  amount: number;
  /** A divided due is paid once everyone who owes a part has paid it. */
  paid: boolean;
  paid_date?: string;
  invoice_number?: string;
  /** Who pays what, main parent first; absent when the bill is not divided. */
  parts?: DuePart[];
}

export interface Statement {
  contact_id: string;
  contact_name: string;
  /** 'YYYY-MM' */
  month: string;
  cycle: BillingCycle;
  lines: StatementLine[];
  /** Package charges before any discount. */
  package_gross: number;
  /** Package charges after the student discounts. */
  package_subtotal: number;
  sibling_discount_percent: number;
  sibling_discount_amount: number;
  /** Flat BTC & Me fee — never discounted, never prorated. */
  group_fee: number;
  /** Names of the students the group fee covers. */
  group_students: string[];
  /** The calculated month total (before per-date overrides). */
  total: number;
  dues: StatementDue[];
  /** Sum of the amounts actually due (after per-date overrides). */
  total_due: number;
  /** Every flag present on the statement's lines. */
  flags: LineFlag[];
  needs_attention: boolean;
  /** The extra parents who pay part of the bill; absent when it is not divided. */
  payers?: BillPayer[];
  /** Set once the month has closed: the statement no longer recalculates. */
  frozen_at?: string;
  /** A month from before Billing v2: totals from the billing records, no lines. */
  legacy?: boolean;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** Parses 'YYYY-MM' into a year and 0-indexed month; null when malformed. */
export function parseMonth(
  month: string,
): { year: number; month: number } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(month ?? '');
  if (!match) return null;
  const m = Number(match[2]);
  if (m < 1 || m > 12) return null;
  return { year: Number(match[1]), month: m - 1 };
}

/** Scheduled slots falling on the days of [from, to] (any span of days). */
export function countSlotsBetween(
  schedule: ScheduleSlot[],
  from: string,
  to: string,
): number {
  if (schedule.length === 0 || from > to) return 0;
  let count = 0;
  for (let key = from; key <= to; key = addDays(key, 1)) {
    const weekday = WEEKDAY_BY_JS_DAY[new Date(`${key}T00:00:00Z`).getUTCDay()];
    count += schedule.filter((s) => s.weekday === weekday).length;
  }
  return count;
}

const clampPercent = (value: number | null | undefined): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(100, value);
};

const validPrice = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * The student's service segments, oldest first: closed history, the current
 * package, then each scheduled change. A scheduled change without its own
 * schedule inherits the one in force before it. Everything is cut off at the
 * service end date.
 */
export function segmentsOf(student: Student): ServiceSegment[] {
  const segments: ServiceSegment[] = (student.package_history ?? [])
    .filter((h) => !!h && !!h.package && !!h.start && !!h.end)
    .map((h) => ({ ...h }));

  const changes = pendingChangesOf(student);
  let schedule = student.schedule;
  if (student.package) {
    const current: ServiceSegment = {
      package: student.package,
      start: keyOf(student.package_start_date),
      custom_monthly_cost: student.custom_monthly_cost,
      custom_sessions_per_week: student.custom_sessions_per_week,
      custom_session_length_min: student.custom_session_length_min,
      price_override: student.price_override,
      discount_percent: student.discount_percent,
      schedule,
      first_week_sessions: student.first_week_sessions,
    };
    if (changes.length > 0) {
      current.end = dayBefore(changes[0].effective.slice(0, 10));
    }
    segments.push(current);
  }
  changes.forEach((change, i) => {
    if (change.schedule && change.schedule.length > 0) {
      schedule = change.schedule;
    }
    const next = changes[i + 1];
    const segment: ServiceSegment = {
      package: change.package,
      start: change.effective.slice(0, 10),
      custom_monthly_cost: change.custom_monthly_cost,
      custom_sessions_per_week: change.custom_sessions_per_week,
      custom_session_length_min: change.custom_session_length_min,
      price_override: change.price_override,
      discount_percent: student.discount_percent,
      schedule,
    };
    if (next) segment.end = dayBefore(next.effective.slice(0, 10));
    segments.push(segment);
  });

  const serviceEnd = keyOf(student.service_end_date);
  const bounded = serviceEnd
    ? segments
        .filter((s) => !s.start || s.start <= serviceEnd)
        .map((s) => ({
          ...s,
          end: s.end && s.end < serviceEnd ? s.end : serviceEnd,
        }))
    : segments;
  return bounded;
}

/** The first and last days of a student's service, from their segments. */
export function serviceBounds(segments: ServiceSegment[]): {
  start?: string;
  end?: string;
} {
  if (segments.length === 0) return {};
  return {
    start: segments[0].start,
    end: segments[segments.length - 1].end,
  };
}

/**
 * The days a month's statement bills for a student: the calendar month,
 * with the week holding the service start and the week holding the service
 * end each moved whole to the month that owns them (the straddling weeks
 * rule). Only those two weeks ever cross a month end.
 */
export function billingWindow(
  bounds: { start?: string; end?: string },
  year: number,
  month: number,
): { from: string; to: string } {
  const monthKey = `${year}-${pad(month + 1)}`;
  let from = dateKey(year, month, 1);
  let to = dateKey(year, month, new Date(year, month + 1, 0).getDate());
  for (const edge of [bounds.start, bounds.end]) {
    if (!edge) continue;
    const week = weekOf(edge);
    if (billingMonthOf(edge) === monthKey) {
      // The week is ours, including its days in the neighbouring month.
      if (week.sunday < from) from = week.sunday;
      if (week.saturday > to) to = week.saturday;
    } else if (week.sunday < from && week.saturday >= from) {
      // The week belongs to the previous month: it takes our first days.
      from = addDays(week.saturday, 1);
    } else if (week.saturday > to && week.sunday <= to) {
      // The week belongs to the next month: it takes our last days.
      to = addDays(week.sunday, -1);
    }
  }
  return { from, to };
}

/**
 * One segment's line for a month; null when the segment misses the month.
 * `window` is the student's billing window for the month (see
 * billingWindow); it defaults to the calendar month.
 */
export function segmentLine(
  segment: ServiceSegment,
  student: Pick<Student, 'id' | 'name'>,
  year: number,
  month: number,
  catalog: PackageCatalog,
  window: { from: string; to: string } = billingWindow({}, year, month),
  weekly: boolean = false,
): StatementLine | null {
  const windowStart = window.from;
  const windowEnd = window.to;
  const from =
    segment.start && segment.start > windowStart ? segment.start : windowStart;
  const to = segment.end && segment.end < windowEnd ? segment.end : windowEnd;
  if (from > to) return null;

  const base: StatementLine = {
    student_id: student.id,
    student_name: student.name ?? '',
    kind: 'package',
    package: segment.package,
    from,
    to,
    sessions_billed: 0,
    sessions_in_month: 0,
    rate: 0,
    monthly_price: 0,
    amount: 0,
    discount_percent: 0,
    discount_amount: 0,
    net: 0,
    flags: [],
  };

  const def = resolvePackageDef(segment.package, catalog, {
    monthlyCost: segment.custom_monthly_cost,
    sessionsPerWeek: segment.custom_sessions_per_week,
    sessionLengthMin: segment.custom_session_length_min,
  });
  if (!def) {
    // An unconfigured Custom package (or one missing from the catalog) can't
    // be priced: shown at $0 and flagged rather than silently dropped.
    return { ...base, flags: ['unpriced'] };
  }

  const overridden = validPrice(segment.price_override);
  const monthly = validPrice(segment.price_override)
    ? segment.price_override
    : def.monthlyCost;
  const rate = perSessionCost({ ...def, monthlyCost: monthly });
  const schedule = segment.schedule ?? [];
  const inMonth = countSlotsBetween(schedule, windowStart, windowEnd);
  const regular = countSlotsBetween(schedule, from, to);
  const oneOff = (segment.first_week_sessions ?? []).filter(
    (s) => !!s && typeof s.date === 'string' && s.date >= from && s.date <= to,
  ).length;
  const billed = regular + oneOff;

  // Without a schedule the sessions can't be counted: bill the full month
  // rather than $0 (the statement is flagged for attention).
  const full = schedule.length === 0 || billed >= inMonth;
  // A weekly family is charged week by week: per session, capped at the
  // weekly price (a full week is the weekly price); the line is their sum.
  const weeks = weekly
    ? lineWeeks(segment, schedule, from, to, rate, {
        ...def,
        monthlyCost: monthly,
      })
    : undefined;
  const amount = weeks
    ? round2(weeks.reduce((sum, w) => sum + w.amount, 0))
    : full
      ? monthly
      : Math.min(monthly, round2(rate * billed));

  const flags: LineFlag[] = [];
  if (!full && from > windowStart) flags.push('prorated_start');
  if (!full && to < windowEnd) flags.push('prorated_end');
  if (overridden) flags.push('price_override');

  return withDiscount(
    {
      ...base,
      sessions_billed: schedule.length === 0 ? 0 : billed,
      sessions_in_month: inMonth,
      rate,
      monthly_price: monthly,
      amount,
      flags,
      ...(weeks ? { weeks } : {}),
    },
    segment.discount_percent,
  );
}

/** A line's charge per Sunday–Saturday week between two dates (weekly families). */
function lineWeeks(
  segment: ServiceSegment,
  schedule: ScheduleSlot[],
  from: string,
  to: string,
  rate: number,
  def: {
    monthlyCost: number;
    sessionsPerWeek: number;
    sessionLengthMin: number;
  },
): LineWeek[] {
  const weekly = weeklyCost(def);
  const weeks: LineWeek[] = [];
  for (
    let sunday = weekOf(from).sunday;
    sunday <= to;
    sunday = addDays(sunday, 7)
  ) {
    const wFrom = sunday > from ? sunday : from;
    const saturday = addDays(sunday, 6);
    const wTo = saturday < to ? saturday : to;
    const oneOff = (segment.first_week_sessions ?? []).filter(
      (s) =>
        !!s && typeof s.date === 'string' && s.date >= wFrom && s.date <= wTo,
    ).length;
    const sessions = countSlotsBetween(schedule, wFrom, wTo) + oneOff;
    // No schedule: the week cannot be counted, so it bills the weekly price.
    const amount =
      schedule.length === 0
        ? weekly
        : Math.min(weekly, round2(rate * sessions));
    weeks.push({ week_start: sunday, sessions, amount });
  }
  return weeks;
}

/** Applies a student discount percent to a line. */
function withDiscount(
  line: StatementLine,
  percent: number | null | undefined,
): StatementLine {
  const pct = clampPercent(percent);
  const discount = round2((line.amount * pct) / 100);
  const flags = [...line.flags];
  if (discount > 0) flags.push('discount');
  return {
    ...line,
    discount_percent: discount > 0 ? pct : 0,
    discount_amount: discount,
    net: round2(line.amount - discount),
    flags,
  };
}

/**
 * Every line a student contributes to a month, oldest first. A month with
 * more than one line is a package-change month: only the outer boundaries
 * keep their prorated start / end flags.
 */
export function studentLines(
  student: Student,
  year: number,
  month: number,
  catalog: PackageCatalog,
  cycle: BillingCycle = 'monthly',
): StatementLine[] {
  const lines: StatementLine[] = [];
  const monthKey = `${year}-${pad(month + 1)}`;

  // Legacy mid-month change (pre-v2 "change today"): the old package's
  // portion was stored as a flat amount for that month only.
  if (
    student.mid_month_change_period === monthKey &&
    student.mid_month_prior_charge
  ) {
    const monthStart = dateKey(year, month, 1);
    const start = keyOf(student.package_start_date);
    lines.push(
      withDiscount(
        {
          student_id: student.id,
          student_name: student.name ?? '',
          kind: 'prior_package',
          package: 'Previous package',
          from: monthStart,
          to: start && start > monthStart ? dayBefore(start) : monthStart,
          sessions_billed: 0,
          sessions_in_month: 0,
          rate: 0,
          monthly_price: 0,
          amount: round2(student.mid_month_prior_charge),
          discount_percent: 0,
          discount_amount: 0,
          net: 0,
          flags: [],
        },
        student.discount_percent,
      ),
    );
  }

  const segments = segmentsOf(student);
  // A weekly family's month is its billing weeks, start to finish; the
  // straddling-weeks rule then holds for every week, not only the two ends.
  const weekly = cycle === 'weekly';
  const window = weekly
    ? billingSpan(year, month)
    : billingWindow(serviceBounds(segments), year, month);
  for (const segment of segments) {
    const line = segmentLine(
      segment,
      student,
      year,
      month,
      catalog,
      window,
      weekly,
    );
    if (line) lines.push(line);
  }

  if (lines.length < 2) return lines;
  const last = lines.length - 1;
  return lines.map((line, i) => ({
    ...line,
    flags: [
      ...line.flags.filter(
        (f) =>
          !(f === 'prorated_start' && i !== 0) &&
          !(f === 'prorated_end' && i !== last),
      ),
      'package_change' as LineFlag,
    ],
  }));
}

/**
 * Where a semi-monthly family pays a student's month: a prorated start on
 * or after the 15th lands entirely on the 15th, a prorated ending before
 * the 15th entirely on the 1st, everything else splits evenly. Dates are
 * compared with the statement month's 15th: a line may begin in the
 * previous month's days (a straddling week).
 */
export function splitKindOf(
  lines: StatementLine[],
  year: number,
  month: number,
): SplitKind {
  if (lines.length === 0) return 'split';
  const first = lines[0];
  const last = lines[lines.length - 1];
  const fifteenth = dateKey(year, month, 15);
  if (first.flags.includes('prorated_start') && first.from >= fifteenth) {
    return 'fifteenth';
  }
  if (last.flags.includes('prorated_end') && last.to < fifteenth) {
    return 'first';
  }
  return 'split';
}

/**
 * True when the student belongs on a month's statement: enrolled (a package
 * or BTC & Me) and either Active or carrying a service end date that reaches
 * the month — so a student who has left stays on the months they were served.
 */
export function isBillableInMonth(
  student: Student,
  year: number,
  month: number,
): boolean {
  if (!student.contact_id) return false;
  if (!student.package && !student.btc_and_me) return false;
  const serviceEnd = keyOf(student.service_end_date);
  // An end whose week belongs to the next month (Mon Nov 30 → December)
  // keeps the student on that month's statement too.
  if (serviceEnd) {
    return (
      serviceEnd >= dateKey(year, month, 1) ||
      billingMonthOf(serviceEnd) === `${year}-${pad(month + 1)}`
    );
  }
  return student.status === STUDENT_STATUS.ACTIVE_STUDENT;
}

/** True when a packaged student can't be priced or prorated confidently. */
export function studentNeedsAttention(
  student: Student,
  catalog: PackageCatalog,
): boolean {
  const def = resolvePackageDef(student.package, catalog, {
    monthlyCost: student.custom_monthly_cost,
    sessionsPerWeek: student.custom_sessions_per_week,
    sessionLengthMin: student.custom_session_length_min,
  });
  if (!def) return true;
  return (
    !student.package_start_date ||
    !student.schedule ||
    student.schedule.length === 0 ||
    // A package change applied without its own schedule leaves the old
    // slots behind (2 days on a 3-a-week package): proration would be off.
    student.schedule.length !== def.sessionsPerWeek
  );
}

/**
 * One family's statement for a month; null when nothing is billable. A
 * family whose students are all on a $0 package still gets a statement
 * (client 2026-10-13): it shows on the Billing page, flagged 'no_charge'.
 * Order of operations: price → proration → student discount → sibling
 * discount (3+ packaged students) → flat group fee → semi-monthly split →
 * per-date override → division between the parents who pay (`payers`).
 */
export function buildStatement(
  contact: Contact,
  students: Student[],
  records: BillingRecord[],
  year: number,
  month: number,
  catalog: PackageCatalog,
  payers: BillPayer[] = [],
): Statement | null {
  const billable = students.filter(
    (s) => s.contact_id === contact.id && isBillableInMonth(s, year, month),
  );
  if (billable.length === 0) return null;

  const packaged = billable.filter((s) => !!s.package);
  const cycle = cycleOf(contact.billing_cycle);
  const lines: StatementLine[] = [];
  let rawFirst = 0;
  // Monthly families may pay a student's month on the 15th (client
  // 2026-11-09): that student's lines are marked and summed apart.
  let rawFifteenth = 0;
  for (const student of packaged) {
    const own = studentLines(student, year, month, catalog, cycle);
    if (cycle === 'monthly' && dueOnFifteenth(student)) {
      for (const line of own) line.due_day = 15;
      rawFifteenth += own.reduce((sum, l) => sum + l.net, 0);
    }
    lines.push(...own);
    const net = own.reduce((sum, l) => sum + l.net, 0);
    const kind = splitKindOf(own, year, month);
    if (kind === 'first') rawFirst += net;
    else if (kind === 'split') rawFirst += net / 2;
  }

  const gross = round2(lines.reduce((sum, l) => sum + l.amount, 0));
  const subtotal = round2(lines.reduce((sum, l) => sum + l.net, 0));
  const groupStudents = billable.filter((s) => s.btc_and_me);
  const groupFee = GROUP_MONTHLY_FEE * groupStudents.length;
  if (lines.length === 0 && groupFee <= 0) return null;

  const discounted = siblingDiscountedTotal(
    subtotal,
    contact.sibling_discount,
    packaged.length,
  );
  const siblingAmount = round2(subtotal - discounted);
  let total = round2(discounted + groupFee);

  let dues: StatementDue[];
  let weekdayMissing = false;
  if (cycle === 'weekly') {
    const weekday = WEEKDAY_BY_JS_DAY.indexOf(contact.billing_weekday ?? '');
    weekdayMissing = weekday < 0;
    dues = weeklyDues(
      lines,
      weekdayMissing ? 6 : weekday,
      subtotal > 0 ? discounted / subtotal : 1,
      groupFee,
      year,
      month,
    );
    total = round2(dues.reduce((sum, d) => sum + d.derived, 0));
  } else {
    const derived: { day: number; amount: number }[] = [];
    if (cycle === 'semi_monthly') {
      const first =
        subtotal > 0 ? round2((discounted * rawFirst) / subtotal) : 0;
      // The flat group fee lands on the 1st for semi-monthly families.
      derived.push({ day: 1, amount: round2(first + groupFee) });
      derived.push({ day: 15, amount: round2(discounted - first) });
    } else if (packaged.some(dueOnFifteenth)) {
      // Each student's month on their own day; the sibling discount is
      // shared in proportion and the group fee lands on the 1st.
      const firstShare =
        subtotal > 0
          ? round2((discounted * (subtotal - rawFifteenth)) / subtotal)
          : 0;
      if (packaged.some((s) => !dueOnFifteenth(s)) || groupFee > 0) {
        derived.push({ day: 1, amount: round2(firstShare + groupFee) });
      }
      derived.push({ day: 15, amount: round2(discounted - firstShare) });
    } else {
      derived.push({ day: 1, amount: total });
    }
    dues = derived.map(({ day, amount }) => ({
      day,
      period_start: dateKey(year, month, day),
      derived: amount,
      override: null,
      amount,
      paid: false,
    }));
  }

  const flags: LineFlag[] = [];
  for (const line of lines) {
    for (const flag of line.flags) {
      if (!flags.includes(flag)) flags.push(flag);
    }
  }
  if (lines.length > 0 && gross <= 0 && groupFee <= 0) flags.push('no_charge');

  return applyRecords(
    {
      contact_id: contact.id!,
      contact_name:
        `${contact.first_name ?? ''} ${contact.last_name ?? ''}`.trim(),
      month: `${year}-${pad(month + 1)}`,
      cycle,
      lines,
      package_gross: gross,
      package_subtotal: subtotal,
      sibling_discount_percent:
        siblingAmount > 0 ? contact.sibling_discount! : 0,
      sibling_discount_amount: siblingAmount,
      group_fee: groupFee,
      group_students: groupStudents.map((s) => s.name ?? ''),
      total,
      dues,
      total_due: round2(dues.reduce((sum, d) => sum + d.amount, 0)),
      flags,
      needs_attention:
        weekdayMissing ||
        packaged.some((s) => studentNeedsAttention(s, catalog)),
      ...(payers.length > 0 ? { payers } : {}),
    },
    records,
  );
}

/** True when a monthly family pays this student's month on the 15th. */
export function dueOnFifteenth(student: Student): boolean {
  return student.billing_due_day === 15;
}

/**
 * A weekly family's dues: one per billing week with something to bill,
 * dated on the family's weekday inside that week. Each week sums the lines'
 * week charges after the student discounts, scaled by the sibling discount;
 * the flat group fee rides on the first due. Weeks with no sessions and no
 * charge are left out, so a $0 package still shows its weeks.
 */
export function weeklyDues(
  lines: StatementLine[],
  weekday: number,
  siblingRatio: number,
  groupFee: number,
  year: number,
  month: number,
): StatementDue[] {
  const byWeek = new Map<string, { sessions: number; net: number }>();
  for (const line of lines) {
    const ratio = line.amount > 0 ? line.net / line.amount : 0;
    for (const week of line.weeks ?? []) {
      const entry = byWeek.get(week.week_start) ?? { sessions: 0, net: 0 };
      entry.sessions += week.sessions;
      entry.net += week.amount * ratio;
      byWeek.set(week.week_start, entry);
    }
  }
  const weeks = [...byWeek.entries()]
    .filter(([, w]) => w.sessions > 0 || w.net > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  if (weeks.length === 0 && groupFee > 0) {
    // A group-only weekly family: the fee alone, on the month's first week.
    weeks.push([billingSpan(year, month).from, { sessions: 0, net: 0 }]);
  }
  return weeks.map(([weekStart, w], i) => {
    const date = addDays(weekStart, weekday);
    const amount = round2(w.net * siblingRatio + (i === 0 ? groupFee : 0));
    return {
      day: Number(date.slice(8, 10)),
      period_start: date,
      derived: amount,
      override: null,
      amount,
      paid: false,
    };
  });
}

/**
 * Lays the per-date billing records over a statement's dues: the paid state,
 * paid date, invoice number and the admin's override. The calculated amounts
 * are never touched, so this is safe on a FROZEN statement too — a month
 * that closed can still be marked paid or corrected with an override. A
 * divided bill is divided here, by the payers stored on the statement.
 */
export function applyRecords(
  statement: Statement,
  records: BillingRecord[],
): Statement {
  const dues: StatementDue[] = statement.dues.map((due) => {
    const record = records.find(
      (r) =>
        !r.payer_id &&
        r.contact_id === statement.contact_id &&
        r.period_start === due.period_start,
    );
    const override =
      typeof record?.amount_override === 'number'
        ? record.amount_override
        : null;
    const merged: StatementDue = {
      day: due.day,
      period_start: due.period_start,
      derived: due.derived,
      override,
      amount: override ?? due.derived,
      paid: record?.paid ?? false,
    };
    if (record?.paid_date) merged.paid_date = record.paid_date;
    if (record?.invoice_number) merged.invoice_number = record.invoice_number;
    return merged;
  });
  const payers = statement.payers ?? [];
  if (payers.length > 0) {
    const split = splitAmounts(
      dues.map((d) => d.amount),
      payers,
    );
    dues.forEach((due, i) => divideDue(due, split[i], statement, records));
  }
  return {
    ...statement,
    dues,
    total_due: round2(dues.reduce((sum, d) => sum + d.amount, 0)),
  };
}

/** Adds each parent's part, with their own payment, to a due. */
function divideDue(
  due: StatementDue,
  [mainAmount, ...amounts]: number[],
  statement: Statement,
  records: BillingRecord[],
): void {
  const main: DuePart = {
    contact_id: statement.contact_id,
    name: statement.contact_name,
    primary: true,
    amount: mainAmount,
    paid: due.paid,
  };
  if (due.paid_date) main.paid_date = due.paid_date;
  const others = statement.payers!.map((payer, i): DuePart => {
    const record = records.find(
      (r) =>
        r.payer_id === payer.contact_id &&
        r.contact_id === statement.contact_id &&
        r.period_start === due.period_start,
    );
    const part: DuePart = {
      contact_id: payer.contact_id,
      name: payer.name,
      primary: false,
      amount: amounts[i],
      paid: record?.paid ?? false,
    };
    if (record?.paid_date) part.paid_date = record.paid_date;
    return part;
  });
  due.parts = [main, ...others];
  const owed = due.parts.filter((p) => p.amount > 0);
  if (owed.length > 0) due.paid = owed.every((p) => p.paid);
}

/**
 * A statement for a month from before Billing v2, built from that month's
 * billing records alone: each record's stored amount is the calculated due.
 * No line breakdown is invented. Null when the family has no record.
 */
export function buildLegacyStatement(
  contact: Pick<Contact, 'id' | 'first_name' | 'last_name'>,
  month: string,
  records: BillingRecord[],
  frozenAt: string,
): Statement | null {
  const own = records
    .filter(
      (r) =>
        !r.payer_id &&
        r.contact_id === contact.id &&
        typeof r.period_start === 'string' &&
        r.period_start.slice(0, 7) === month &&
        /^\d{4}-\d{2}-\d{2}$/.test(r.period_start),
    )
    .sort((a, b) => (a.period_start < b.period_start ? -1 : 1));
  if (own.length === 0) return null;
  const semi = own.some(
    (r) => r.cycle === 'semi_monthly' || r.cycle === 'biweekly',
  );
  const dues: StatementDue[] = own.map((r) => {
    const amount = round2(typeof r.amount === 'number' ? r.amount : 0);
    return {
      day: Number(r.period_start.slice(8, 10)),
      period_start: r.period_start,
      derived: amount,
      override: null,
      amount,
      paid: false,
    };
  });
  const total = round2(dues.reduce((sum, d) => sum + d.derived, 0));
  return applyRecords(
    {
      contact_id: contact.id!,
      contact_name:
        `${contact.first_name ?? ''} ${contact.last_name ?? ''}`.trim(),
      month,
      cycle: semi ? 'semi_monthly' : 'monthly',
      lines: [],
      package_gross: total,
      package_subtotal: total,
      sibling_discount_percent: 0,
      sibling_discount_amount: 0,
      group_fee: 0,
      group_students: [],
      total,
      dues,
      total_due: total,
      flags: [],
      needs_attention: false,
      frozen_at: frozenAt,
      legacy: true,
    },
    own,
  );
}

/** Every family's statement for a month, sorted by contact name. */
export function buildStatements(
  contacts: Contact[],
  students: Student[],
  records: BillingRecord[],
  year: number,
  month: number,
  catalog: PackageCatalog,
): Statement[] {
  const contactIds = new Set(
    students.filter((s) => !!s.contact_id).map((s) => s.contact_id),
  );
  const statements: Statement[] = [];
  for (const contact of contacts) {
    if (!contact.id || !contactIds.has(contact.id)) continue;
    const statement = buildStatement(
      contact,
      students,
      records,
      year,
      month,
      catalog,
      payersOf(contact.id, contacts, `${year}-${pad(month + 1)}`),
    );
    if (statement) statements.push(statement);
  }
  return statements.sort((a, b) =>
    a.contact_name.localeCompare(b.contact_name),
  );
}
