/**
 * Families with several parents (client 2026-11-04). The contact that owns
 * the students is the family and its MAIN parent; every other parent or
 * guardian is a contact of their own whose `family_id` names the main one.
 */

/** The link stored on an extra parent's contact. */
export interface FamilyLink {
  family_id: string;
  relationship?: string;
}

/** POST /contacts/:id/guardians: link `contact_id`, or create a new person. */
export class AddGuardianRequest {
  contact_id?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  phone_number?: string;
  relationship?: string;
}

/** PUT /contacts/:id/guardians/:guardianId; a blank relationship clears it. */
export class UpdateGuardianRequest {
  relationship?: string;
}

/** An extra parent as the family's page lists them. */
export interface GuardianView {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone_number: string;
  relationship: string;
}
