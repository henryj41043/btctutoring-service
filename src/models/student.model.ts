export class ScheduleSlot {
  weekday: string;
  start_time: string; // 'HH:mm'
  end_time: string; // 'HH:mm'
  /** Optional per-slot tutor override; absent = the student's assigned (primary) tutor. */
  tutor_id?: string;
}

/**
 * One scheduled package change. `effective` ('YYYY-MM-01') is the key —
 * unique per student — so no synthetic id is needed.
 */
export class PendingChange {
  package: string;
  /** 'YYYY-MM-DD', always the 1st of a month. */
  effective: string;
  custom_monthly_cost?: number;
  custom_sessions_per_week?: number;
  custom_session_length_min?: number;
  /** The new package's weekly slots, swapped in at promotion (omitted when unset). */
  schedule?: ScheduleSlot[];
  /** The effective date this change's advance notice was sent for (cron-only writer). */
  notice_sent?: string;
  /** Monthly price replacing the new package's price (Billing v2). */
  price_override?: number;
}

/** A one-off tutoring session in a segment's start week (counts for proration). */
export class FirstWeekSession {
  date: string; // 'YYYY-MM-DD'
  start_time: string; // 'HH:mm'
  end_time: string; // 'HH:mm'
  tutor_id?: string;
}

/**
 * A closed service segment (Billing v2): the package, price and schedule a
 * student was on between two dates, kept so past months never re-derive from
 * the student's current settings.
 */
export class PackageSegment {
  package: string;
  start: string; // 'YYYY-MM-DD'
  end: string; // 'YYYY-MM-DD', inclusive
  custom_monthly_cost?: number;
  custom_sessions_per_week?: number;
  custom_session_length_min?: number;
  price_override?: number;
  discount_percent?: number;
  schedule?: ScheduleSlot[];
  first_week_sessions?: FirstWeekSession[];
}

/** A dated lot of remaining make-up minutes; expires 90 days after earned_date. */
export class MakeupBatch {
  minutes: number;
  earned_date: string; // ISO
}

export class Student {
  id?: string;
  contact_id: string;
  name: string;
  birthday: string;
  /** 'YYYY-MM-DD' trial-session date (per student; replaces contact.trial_date). */
  trial_date?: string;
  status: string;
  /** True once the student has finished onboarding; gates status/package/tutor/schedule edits. */
  onboarding_complete?: boolean;
  assigned_tutor_id: string;
  package: string;
  scholarship?: boolean;
  /** Enrolled in the "BTC & Me" group program — bills a flat monthly fee. */
  btc_and_me?: boolean;
  /**
   * Monthly families only: 15 when this student's month is due on the 15th
   * instead of the 1st (client 2026-11-09). Absent = the 1st.
   */
  billing_due_day?: number | null;
  schedule?: ScheduleSlot[];
  package_start_date?: string;
  auto_renew?: boolean;
  custom_monthly_cost?: number;
  custom_sessions_per_week?: number;
  custom_session_length_min?: number;
  make_up_minutes: number;
  /** Dated lots of remaining make-up minutes (source of truth for the balance). */
  make_up_batches?: MakeupBatch[];
  /** When true, make-up minutes never expire. */
  make_up_never_expire?: boolean;
  /** Extra tutor planning minutes credited per counted session (payroll). */
  extra_planning_minutes?: number;
  /** Per-tutor overrides of extra_planning_minutes ([] on save = clear all). */
  extra_planning_by_tutor?: { tutor_id: string; minutes: number }[];
  /** Old package's prorated portion for a mid-month package change month. */
  mid_month_prior_charge?: number;
  /**
   * Scheduled package changes, oldest effective first; each is applied by
   * the 1st-of-month cron on its effective date ([] on save = clear all).
   */
  pending_changes?: PendingChange[];
  /** @deprecated Single-change scalars; read as a one-entry list, never written ('' = clear). */
  pending_package?: string;
  /** @deprecated See pending_changes. */
  pending_custom_monthly_cost?: number;
  /** @deprecated See pending_changes. */
  pending_custom_sessions_per_week?: number;
  /** @deprecated See pending_changes. */
  pending_custom_session_length_min?: number;
  /** @deprecated See pending_changes. */
  pending_package_effective?: string;
  /** @deprecated See pending_changes (notice_sent per entry). */
  pending_change_notice_sent?: string;
  /** @deprecated See pending_changes (schedule per entry). */
  pending_schedule?: ScheduleSlot[];
  /** The 'YYYY-MM' the mid_month_prior_charge applies to (that month only). */
  mid_month_change_period?: string;
  /** 'YYYY-MM-DD' last day of service (inclusive); the final month prorates to it. */
  service_end_date?: string | null;
  /** The status applied by the daily job once service (and make-ups) ended. */
  end_status?: string | null;
  /**
   * 'YYYY-MM-DD' last day a make-up may be held, on or after service_end_date.
   * Moves only the make-up minutes and the end status: billing and regular
   * sessions keep to service_end_date. Absent = make-ups end with service.
   */
  makeup_end_date?: string | null;
  /** The service_end_date the admins were reminded about (daily job). */
  end_reminder_sent?: string;
  /** Monthly price replacing the package's price for this student (null on save = clear). */
  price_override?: number | null;
  /** Percent (0-100) taken off this student's package charge (null or 0 on save = clear). */
  discount_percent?: number | null;
  discount_reason?: string | null;
  /** One-off sessions in the current segment's start week. */
  first_week_sessions?: FirstWeekSession[];
  /** Closed service segments, oldest first. */
  package_history?: PackageSegment[];
  /** @deprecated Replaced by package-driven scheduling; retained for old records. */
  available_minutes?: number;
}
