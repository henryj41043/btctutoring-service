import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ContactsModel } from '../models/contacts.model';
import { Contact } from '../models/contact.model';
import { FamilyLink } from '../models/guardian.model';
import { randomUUID } from 'crypto';
import { WEEKDAY_BY_JS_DAY } from '../sessions/session-builder';
import { cleanAvailability } from './availability';
import { hasShareFrom } from '../billing/bill-split';
import { easternDateKey } from '../billing/eastern-time';

/** Billing cycles a contact may carry ('biweekly' and 'custom' are legacy). */
export const BILLING_CYCLES = [
  'monthly',
  'semi_monthly',
  'weekly',
  'biweekly',
  'custom',
];

/** The slice of a DocumentClient scan page the summary listing consumes. */
interface SummaryScanPage {
  Items?: Record<string, unknown>[];
  LastEvaluatedKey?: Record<string, unknown>;
}

/** The service value of an applicant (hiring pipeline) contact. */
const EMPLOYMENT_INQUIRY = 'Employment Inquiry';

/** Refusal while other parents still point at this contact. */
export const HAS_LINKED_PARENTS =
  'This contact has parents or guardians linked to them. Remove those links first.';
export const PAYS_A_SHARE =
  'This person pays part of the family’s bill. End their share first.';

@Injectable()
export class ContactsService {
  constructor(private readonly documentClient: DynamoDBDocumentClient) {}

  async getContact(id: string) {
    // Keyed GetItem; array-of-one preserves the old scan-result shape.
    return ContactsModel.get(id)
      .then((contact) => {
        return contact ? [contact] : [];
      })
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  async getContacts() {
    return ContactsModel.scan()
      .all()
      .exec()
      .then((contacts) => {
        return contacts;
      })
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /**
   * Lean projection for the contacts table: only the columns the list renders
   * (the full record is fetched by id when a contact is opened). Uses the raw
   * DocumentClient instead of dynamoose — dynamoose's per-item Item/schema
   * machinery dominates list latency at 1,200+ rows (~9x slower than a plain
   * projected scan, measured), and a read-only list needs no validation.
   */
  async getContactsSummary(): Promise<Record<string, unknown>[]> {
    try {
      const items: Record<string, unknown>[] = [];
      let lastKey: Record<string, unknown> | undefined = undefined;
      do {
        const page = (await this.documentClient.send(
          new ScanCommand({
            TableName: 'BTCTutoring-Contacts-Table',
            ProjectionExpression:
              '#id, #fn, #ln, #em, #ph, #sv, #ug, #st, #ss, #sst, #ebe, #hir, #ir, #fam, #rel',
            ExpressionAttributeNames: {
              '#id': 'id',
              '#fn': 'first_name',
              '#ln': 'last_name',
              '#em': 'email',
              '#ph': 'phone_number',
              '#sv': 'service',
              '#ug': 'user_group',
              '#st': 'status',
              // Scholarship flag + state feed the contacts-table filter.
              '#ss': 'scholarship_student',
              '#sst': 'scholarship_state',
              // Feeds the contacts table's copy-all-emails exclusion.
              '#ebe': 'exclude_bulk_email',
              // Inquiry dates (epoch ms): the contacts table's "Applied"
              // column + newest-first order for employment inquiries.
              '#hir': 'hiring_inquiry_received',
              '#ir': 'inquiry_received',
              // Extra parents: the family they belong to.
              '#fam': 'family_id',
              '#rel': 'relationship',
            },
            ExclusiveStartKey: lastKey,
          }),
        )) as unknown as SummaryScanPage;
        items.push(...(page.Items ?? []));
        lastKey = page.LastEvaluatedKey;
      } while (lastKey);
      return items;
    } catch (error) {
      Logger.error((error as Error).message, error);
      return Promise.reject(error as Error);
    }
  }

  /**
   * CURRENT admins (user_group=Admins AND current staff: service=Hiring,
   * status=Staff) — the reminder digest recipients. Former staff and
   * employment inquiries may still carry the group; they must never receive
   * admin email (client 2026-09-14). See isCurrentAdmin.
   */
  async getAdminContacts() {
    return ContactsModel.scan({
      user_group: { eq: 'Admins' },
      service: { eq: 'Hiring' },
      status: { eq: 'Staff' },
    })
      .all()
      .exec()
      .then((contacts) => {
        return contacts;
      })
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /** Current staff only (service=Hiring, status=Staff) — the tutor dropdowns. */
  async getStaffContacts() {
    return ContactsModel.scan({
      service: { eq: 'Hiring' },
      status: { eq: 'Staff' },
    })
      .all()
      .exec()
      .then((contacts) => {
        return contacts;
      })
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /**
   * A contact's unique identifier is their email. Compares case-insensitively
   * (and ignoring surrounding whitespace) so Jane@x.com can't duplicate
   * jane@x.com.
   */
  private async findByEmail(email: string): Promise<Contact | undefined> {
    const normalized = email.trim().toLowerCase();
    const contacts = (await ContactsModel.scan()
      .all()
      .exec()) as unknown as Contact[];
    return contacts.find((c) => c.email?.trim().toLowerCase() === normalized);
  }

  /**
   * Rejects an unknown billing cycle, and a weekly family without a valid
   * weekday, before anything is written. 'biweekly' and 'custom' are legacy
   * values the statement engine reads as semi-monthly and monthly.
   */
  private assertBilling(contact: Contact): void {
    const cycle = contact.billing_cycle;
    if (
      cycle !== undefined &&
      cycle !== null &&
      cycle !== '' &&
      !BILLING_CYCLES.includes(cycle)
    ) {
      throw new BadRequestException(
        `billing_cycle must be one of: ${BILLING_CYCLES.join(', ')}.`,
      );
    }
    const weekday = contact.billing_weekday;
    if (
      weekday !== undefined &&
      weekday !== null &&
      weekday !== '' &&
      !WEEKDAY_BY_JS_DAY.includes(weekday)
    ) {
      throw new BadRequestException(
        `billing_weekday must be one of: ${WEEKDAY_BY_JS_DAY.join(', ')}.`,
      );
    }
    if (cycle === 'weekly' && !weekday) {
      throw new BadRequestException(
        'A weekly billing cycle needs the weekday the family is billed on.',
      );
    }
  }

  /**
   * `link` makes the new contact an extra parent of a family. It is a
   * separate argument so a request body can never set it (GuardiansService
   * checks the family first).
   */
  async createContact(contact: Contact, link?: FamilyLink) {
    this.assertBilling(contact);
    if (contact.email && (await this.findByEmail(contact.email))) {
      throw new ConflictException('A contact with this email already exists.');
    }
    const newUuid: string = randomUUID();
    const newContact = new ContactsModel({
      id: newUuid,
      ...link,
      first_name: contact.first_name,
      last_name: contact.last_name,
      email: contact.email,
      phone_number: contact.phone_number,
      address_line1: contact.address_line1,
      address_line2: contact.address_line2,
      city: contact.city,
      state: contact.state,
      zip: contact.zip,
      service: contact.service,
      status: contact.status,
      billing_cycle: contact.billing_cycle,
      billing_weekday: contact.billing_weekday,
      sibling_discount: contact.sibling_discount,
      cc_authorization_received: contact.cc_authorization_received,
      twenty_five_deducted: contact.twenty_five_deducted,
      special_circumstance: contact.special_circumstance,
      scholarship_state: contact.scholarship_state,
      invoice_Month: contact.invoice_Month,
      date_funds_requested_by_btc: contact.date_funds_requested_by_btc,
      date_funds_requested_by_family: contact.date_funds_requested_by_family,
      invoice_number: contact.invoice_number,
      invoice_paid_date: contact.invoice_paid_date,
      inquiry_received: contact.inquiry_received,
      inquiry_note_from_parent: contact.inquiry_note_from_parent,
      consult_date: contact.consult_date,
      twenty_five_received: contact.twenty_five_received,
      twenty_five_status: contact.twenty_five_status,
      scholarship_student: contact.scholarship_student,
      scholarship_name: contact.scholarship_name,
      trial_date: contact.trial_date,
      registration_sent: contact.registration_sent,
      registration_received: contact.registration_received,
      title: contact.title,
      currently_accepting_students: contact.currently_accepting_students,
      is_tutor: contact.is_tutor,
      exclude_bulk_email: contact.exclude_bulk_email,
      availability: contact.availability?.map((block) => ({
        days: block.days,
        start_time: block.start_time,
        end_time: block.end_time,
      })),
      zoom_link: contact.zoom_link,
      hourly_rate: contact.hourly_rate,
      hire_type: contact.hire_type,
      // An employment inquiry is dated when it is entered unless the admin
      // supplied the real date — the contacts table orders applicants by it.
      hiring_inquiry_received:
        contact.hiring_inquiry_received ??
        (contact.service === EMPLOYMENT_INQUIRY ? new Date() : undefined),
      interview_offer_sent: contact.interview_offer_sent,
      interview_scheduled: contact.interview_scheduled,
      offer_sent: contact.offer_sent,
      onboarding_paperwork_received: contact.onboarding_paperwork_received,
      training_completed: contact.training_completed,
      user_profile_created: contact.user_profile_created,
      user_group: contact.user_group,
    });
    return newContact
      .save()
      .then(() => {
        return Promise.resolve({
          id: newUuid,
          message: 'Contact created successfully.',
        });
      })
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /**
   * Drops undefined entries from an update payload. The app omits
   * form-disabled fields entirely (e.g. `status` for a non-admin saving their
   * own page), and writing those through as undefined would erase stored
   * values — a status wipe would silently drop a tutor off the staff scans.
   * Empty strings still pass through, so deliberate clears keep working.
   */
  private stripUndefined(
    attributes: Record<string, unknown>,
  ): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(attributes).filter(([, value]) => value !== undefined),
    );
  }

  async updateContact(contact: Contact) {
    this.assertBilling(contact);
    // Same uniqueness rule as create: an edit must not collide two contacts
    // onto one email (the record being edited may of course keep its own).
    if (contact.email) {
      const existing = await this.findByEmail(contact.email);
      if (existing && existing.id !== contact.id) {
        throw new ConflictException(
          'A contact with this email already exists.',
        );
      }
    }
    return ContactsModel.update(
      {
        id: contact.id,
      },
      this.stripUndefined({
        first_name: contact.first_name,
        last_name: contact.last_name,
        email: contact.email,
        phone_number: contact.phone_number,
        address_line1: contact.address_line1,
        address_line2: contact.address_line2,
        city: contact.city,
        state: contact.state,
        zip: contact.zip,
        service: contact.service,
        status: contact.status,
        billing_cycle: contact.billing_cycle,
        billing_weekday: contact.billing_weekday,
        sibling_discount: contact.sibling_discount,
        cc_authorization_received: contact.cc_authorization_received,
        twenty_five_deducted: contact.twenty_five_deducted,
        special_circumstance: contact.special_circumstance,
        scholarship_state: contact.scholarship_state,
        invoice_Month: contact.invoice_Month,
        date_funds_requested_by_btc: contact.date_funds_requested_by_btc,
        date_funds_requested_by_family: contact.date_funds_requested_by_family,
        invoice_number: contact.invoice_number,
        invoice_paid_date: contact.invoice_paid_date,
        inquiry_received: contact.inquiry_received,
        inquiry_note_from_parent: contact.inquiry_note_from_parent,
        consult_date: contact.consult_date,
        twenty_five_received: contact.twenty_five_received,
        twenty_five_status: contact.twenty_five_status,
        scholarship_student: contact.scholarship_student,
        scholarship_name: contact.scholarship_name,
        trial_date: contact.trial_date,
        registration_sent: contact.registration_sent,
        registration_received: contact.registration_received,
        title: contact.title,
        currently_accepting_students: contact.currently_accepting_students,
        is_tutor: contact.is_tutor,
        exclude_bulk_email: contact.exclude_bulk_email,
        availability: contact.availability?.map((block) => ({
          days: block.days,
          start_time: block.start_time,
          end_time: block.end_time,
        })),
        zoom_link: contact.zoom_link,
        hourly_rate: contact.hourly_rate,
        hire_type: contact.hire_type,
        hiring_inquiry_received: contact.hiring_inquiry_received,
        interview_offer_sent: contact.interview_offer_sent,
        interview_scheduled: contact.interview_scheduled,
        offer_sent: contact.offer_sent,
        onboarding_paperwork_received: contact.onboarding_paperwork_received,
        training_completed: contact.training_completed,
        user_profile_created: contact.user_profile_created,
        user_group: contact.user_group,
      }),
    )
      .then((updatedContact) => {
        return updatedContact;
      })
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /**
   * A tutor changes their OWN tutoring availability (client 2026-11-26).
   * Writes that one field of that one record and nothing else: every other
   * contact field stays an admin's to edit. Returns only what was written,
   * never the record (it carries admin-only data).
   */
  async updateOwnAvailability(contactId: string, availability: unknown) {
    const blocks = cleanAvailability(availability);
    // An update would create a missing record; refuse an unknown id instead.
    const [existing] = await this.getContact(contactId);
    if (!existing) {
      throw new NotFoundException('Contact not found.');
    }
    return ContactsModel.update({ id: contactId }, { availability: blocks })
      .then(() => ({ id: contactId, availability: blocks }))
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  async deleteContact(id: string) {
    // Deleting the main parent would leave the others in a family that no
    // longer exists.
    const linked = await ContactsModel.scan({ family_id: { eq: id } })
      .all()
      .exec()
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
    if (linked.length > 0) throw new ConflictException(HAS_LINKED_PARENTS);
    // Nor may someone vanish from a bill they still pay part of.
    const [contact] = (await this.getContact(id)) as unknown as Contact[];
    const thisMonth = easternDateKey(new Date()).slice(0, 7);
    if (contact?.family_id && hasShareFrom(contact.billing_shares, thisMonth)) {
      throw new ConflictException(PAYS_A_SHARE);
    }
    return ContactsModel.delete({
      id: id,
    })
      .then(() => {
        return Promise.resolve({
          id: id,
          message: 'Contact deleted successfully.',
        });
      })
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }
}
