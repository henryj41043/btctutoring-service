/**
 * Families with several parents (client 2026-11-04). The contact that owns
 * the students is the family and its MAIN parent; every other parent or
 * guardian is a contact of their own whose `family_id` names the main one.
 */

/**
 * What an extra parent pays of the family's bill from a month on ('YYYY-MM'):
 * a percentage of it, or a fixed amount a month. The share in force is the
 * latest one not after the month; a value of 0 ends it.
 */
export class BillingShare {
  from_month: string;
  kind: 'percent' | 'fixed';
  value: number;
}

/** The link stored on an extra parent's contact. */
export interface FamilyLink {
  family_id: string;
  relationship?: string;
  /** Present (true) when they also get the family's session notes. */
  family_emails?: true;
}

/** POST /contacts/:id/guardians: link `contact_id`, or create a new person. */
export class AddGuardianRequest {
  contact_id?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  phone_number?: string;
  relationship?: string;
  family_emails?: boolean;
}

/**
 * PUT /contacts/:id/guardians/:guardianId; a blank relationship clears it,
 * and only what is sent changes.
 */
export class UpdateGuardianRequest {
  relationship?: string;
  family_emails?: boolean;
}

/** An extra parent as the family's page lists them. */
export interface GuardianView {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone_number: string;
  relationship: string;
  /** Oldest first; empty when they pay no part of the bill. */
  billing_shares: BillingShare[];
  /** Also gets the family's session notes (the main parent always does). */
  family_emails: boolean;
}
