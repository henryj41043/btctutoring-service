import {
  IsArray,
  IsDate,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { BillingShare } from './guardian.model';

export class AvailabilityBlock {
  @IsArray()
  @IsString({ each: true })
  days: string[];

  @IsString()
  start_time: string;

  @IsString()
  end_time: string;
}

/**
 * Mailing address fields: admin-only data. Stripped from every contact
 * record returned to a non-admin.
 */
export const CONTACT_ADDRESS_FIELDS = [
  'address_line1',
  'address_line2',
  'city',
  'state',
  'zip',
] as const;

export class Contact {
  id?: string;
  first_name: string;
  last_name: string;
  email: string;
  phone_number: string;
  @IsOptional()
  @IsString()
  address_line1?: string;
  @IsOptional()
  @IsString()
  address_line2?: string;
  @IsOptional()
  @IsString()
  city?: string;
  @IsOptional()
  @IsString()
  state?: string;
  @IsOptional()
  @IsString()
  zip?: string;
  /**
   * Set only on an extra parent or guardian: the main parent's contact id,
   * and how they relate to the family. Written by the guardian routes alone.
   */
  family_id?: string;
  relationship?: string;
  /** What this extra parent pays of the family's bill, by month. */
  billing_shares?: BillingShare[];
  /** True when this extra parent also gets the family's session notes. */
  family_emails?: boolean;
  service: string;
  status?: string;
  monthly_charge?: number;
  charge_per_billing_cycle?: number;
  amount_to_be_paid_this_month?: number;
  billing_cycle?: string;
  /** Weekly families: 'SUNDAY' … 'SATURDAY', the day each due falls on. */
  billing_weekday?: string;
  /** Percent (0–100) off the family's recurring billing when 2+ students are enrolled. */
  sibling_discount?: number;
  cc_authorization_received?: boolean;
  twenty_five_deducted?: boolean;
  payment_one_received?: boolean;
  payment_two_received?: boolean;
  payment_three_received?: boolean;
  payment_four_received?: boolean;
  special_circumstance?: string;
  scholarship_state?: string;
  invoice_Month?: string;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  date_funds_requested_by_btc?: Date;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  date_funds_requested_by_family?: Date;
  invoice_number?: string;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  invoice_paid_date?: Date;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  inquiry_received?: Date;
  inquiry_note_from_parent?: string;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  consult_date?: Date;
  twenty_five_received?: boolean;
  /** 'Pending' | 'Received' | 'N/A' — supersedes twenty_five_received. */
  twenty_five_status?: string;
  scholarship_student?: boolean;
  scholarship_name?: string;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  trial_date?: Date;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  registration_sent?: Date;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  registration_received?: Date;
  title?: string;
  currently_accepting_students?: boolean;
  /** Staff role: tutors appear in tutoring dropdowns; undefined = true (legacy staff). */
  is_tutor?: boolean;
  /** Excluded from the contacts table's "copy all emails" bulk-email list. */
  exclude_bulk_email?: boolean;
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AvailabilityBlock)
  availability?: AvailabilityBlock[];
  zoom_link?: string;
  hourly_rate?: number;
  /** Staff hire classification for payroll/tax purposes: 'W2' | '1099'. */
  hire_type?: string;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  hiring_inquiry_received?: Date;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  interview_offer_sent?: Date;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  interview_scheduled?: Date;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  offer_sent?: Date;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  onboarding_paperwork_received?: Date;
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  training_completed?: Date;
  user_profile_created?: boolean;
  user_group?: string;
}
