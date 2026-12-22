import * as dynamoose from 'dynamoose';

export const ContactsSchema = new dynamoose.Schema({
  id: {
    type: String,
    hashKey: true,
  },
  first_name: String,
  last_name: String,
  email: String,
  phone_number: String,
  // Mailing address (admin-only; never returned to non-admins).
  address_line1: String,
  address_line2: String,
  city: String,
  state: String,
  zip: String,
  // An extra parent or guardian: the main parent's contact id (see
  // guardian.model). Absent on the main parent and on everyone else.
  family_id: String,
  relationship: String,
  // True when this extra parent also gets the family's session notes.
  family_emails: Boolean,
  billing_shares: {
    type: Array,
    schema: [
      {
        type: Object,
        schema: { from_month: String, kind: String, value: Number },
      },
    ],
  },
  service: String,
  status: String,
  monthly_charge: Number,
  charge_per_billing_cycle: Number,
  amount_to_be_paid_this_month: Number,
  billing_cycle: String,
  // Weekly families: the weekday each due falls on ('SUNDAY'…'SATURDAY').
  billing_weekday: String,
  sibling_discount: Number,
  cc_authorization_received: Boolean,
  twenty_five_deducted: Boolean,
  payment_one_received: Boolean,
  payment_two_received: Boolean,
  payment_three_received: Boolean,
  payment_four_received: Boolean,
  special_circumstance: String,
  scholarship_state: String,
  invoice_Month: String,
  date_funds_requested_by_btc: Date,
  date_funds_requested_by_family: Date,
  invoice_number: String,
  invoice_paid_date: Date,
  inquiry_received: Date,
  inquiry_note_from_parent: String,
  consult_date: Date,
  twenty_five_received: Boolean,
  twenty_five_status: String,
  scholarship_student: Boolean,
  scholarship_name: String,
  trial_date: Date,
  registration_sent: Date,
  registration_received: Date,
  title: String,
  currently_accepting_students: Boolean,
  is_tutor: Boolean,
  // Excluded from the contacts table's "copy all emails" bulk-email list.
  exclude_bulk_email: Boolean,
  // Deprecated: replaced by structured `availability` below. Kept so reads of
  // pre-existing records with free-text availability don't error.
  tutoring_availability: String,
  availability: {
    type: Array,
    schema: [
      {
        type: Object,
        schema: {
          days: { type: Array, schema: [String] },
          start_time: String,
          end_time: String,
        },
      },
    ],
  },
  zoom_link: String,
  hourly_rate: Number,
  hire_type: String,
  hiring_inquiry_received: Date,
  interview_offer_sent: Date,
  interview_scheduled: Date,
  offer_sent: Date,
  onboarding_paperwork_received: Date,
  training_completed: Date,
  user_profile_created: Boolean,
  user_group: String,
});
