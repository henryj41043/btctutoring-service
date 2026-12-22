import * as dynamoose from 'dynamoose';

/** One weekly slot; shared by the live schedule and every pending change. */
const SCHEDULE_SLOT_SCHEMA = {
  type: Object,
  schema: {
    weekday: String,
    start_time: String,
    end_time: String,
    // Optional per-slot tutor override; absent = the assigned tutor.
    tutor_id: String,
  },
};

/** A one-off session in a segment's start week (Billing v2). */
const FIRST_WEEK_SESSION_SCHEMA = {
  type: Object,
  schema: {
    date: String,
    start_time: String,
    end_time: String,
    tutor_id: String,
  },
};

export const StudentsSchema = new dynamoose.Schema({
  id: {
    type: String,
    hashKey: true,
  },
  contact_id: String,
  name: String,
  birthday: String,
  trial_date: String,
  status: String,
  onboarding_complete: Boolean,
  assigned_tutor_id: String,
  package: String,
  scholarship: Boolean,
  // Enrolled in the "BTC & Me" group program (flat monthly fee billing).
  btc_and_me: Boolean,
  // 15 = a monthly family pays this student's month on the 15th (absent = 1st).
  billing_due_day: Number,
  schedule: {
    type: Array,
    schema: [SCHEDULE_SLOT_SCHEMA],
  },
  package_start_date: String,
  auto_renew: Boolean,
  custom_monthly_cost: Number,
  custom_sessions_per_week: Number,
  custom_session_length_min: Number,
  make_up_minutes: Number,
  // Dated lots of remaining make-up minutes; each expires 90 days after
  // earned_date unless make_up_never_expire is set. Source of truth for the
  // make-up balance (make_up_minutes is a denormalized snapshot).
  make_up_batches: {
    type: Array,
    schema: [
      {
        type: Object,
        schema: {
          minutes: Number,
          earned_date: String,
        },
      },
    ],
  },
  make_up_never_expire: Boolean,
  // Extra tutor planning minutes credited per counted session (payroll).
  extra_planning_minutes: Number,
  // Per-tutor overrides of extra_planning_minutes (default + overrides model):
  // a tutor listed here earns THIS many extra planning minutes per counted
  // session with the student; unlisted tutors earn the default above.
  extra_planning_by_tutor: {
    type: Array,
    schema: [
      {
        type: Object,
        schema: {
          tutor_id: String,
          minutes: Number,
        },
      },
    ],
  },
  // Mid-month package change: the old package's prorated portion for the change
  // month, applied on top of the new package's charge only in that month.
  mid_month_prior_charge: Number,
  mid_month_change_period: String,
  // Scheduled package changes, oldest effective first: each is applied by
  // the 1st-of-month cron once its effective date arrives; billing resolves
  // the latest change whose effective month <= the billed month even before
  // promotion.
  pending_changes: {
    type: Array,
    schema: [
      {
        type: Object,
        schema: {
          package: String,
          // 'YYYY-MM-DD', always the 1st of a month.
          effective: String,
          custom_monthly_cost: Number,
          custom_sessions_per_week: Number,
          custom_session_length_min: Number,
          // The effective date this change's advance notice was sent for.
          notice_sent: String,
          // Monthly price replacing the new package's price (Billing v2).
          price_override: Number,
          // The new package's weekly slots, swapped in at promotion.
          schedule: { type: Array, schema: [SCHEDULE_SLOT_SCHEMA] },
        },
      },
    ],
  },
  // DEPRECATED single-change scalars (replaced by pending_changes): kept so
  // leftover records read cleanly and the $REMOVE paths stay schema-known.
  pending_package: String,
  pending_custom_monthly_cost: Number,
  pending_custom_sessions_per_week: Number,
  pending_custom_session_length_min: Number,
  // 'YYYY-MM-DD', always the 1st of a month.
  pending_package_effective: String,
  // The effective date the 14-day advance-notice email was sent for (cron
  // idempotency); cleared with the other pending fields.
  pending_change_notice_sent: String,
  // The new package's weekly slots, swapped in at promotion.
  pending_schedule: {
    type: Array,
    schema: [SCHEDULE_SLOT_SCHEMA],
  },
  // Billing v2: last day of service (inclusive) and the status the daily job
  // applies once it has passed.
  service_end_date: String,
  end_status: String,
  // Last day a make-up may be held after the end date (absent = the end date).
  makeup_end_date: String,
  // The end date the admins were reminded about (two weeks ahead); a moved
  // end date no longer matches and is announced again.
  end_reminder_sent: String,
  // Billing v2: per-student monthly price and discount percent (any package).
  price_override: Number,
  discount_percent: Number,
  discount_reason: String,
  first_week_sessions: {
    type: Array,
    schema: [FIRST_WEEK_SESSION_SCHEMA],
  },
  // Billing v2: closed service segments, oldest first, so past months never
  // re-derive from the student's current settings.
  package_history: {
    type: Array,
    schema: [
      {
        type: Object,
        schema: {
          package: String,
          start: String,
          end: String,
          custom_monthly_cost: Number,
          custom_sessions_per_week: Number,
          custom_session_length_min: Number,
          price_override: Number,
          discount_percent: Number,
          schedule: { type: Array, schema: [SCHEDULE_SLOT_SCHEMA] },
          first_week_sessions: {
            type: Array,
            schema: [FIRST_WEEK_SESSION_SCHEMA],
          },
        },
      },
    ],
  },
  // Deprecated: replaced by package-driven scheduling. Kept so reads of
  // pre-existing records don't error.
  available_minutes: Number,
});
