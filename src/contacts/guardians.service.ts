import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ContactsModel } from '../models/contacts.model';
import { StudentsModel } from '../models/students.model';
import { BillingModel } from '../models/billing.model';
import { BillingRecord } from '../models/billing-record.model';
import { Contact } from '../models/contact.model';
import {
  AddGuardianRequest,
  BillingShare,
  FamilyLink,
  GuardianView,
  UpdateGuardianRequest,
} from '../models/guardian.model';
import {
  hasShareFrom,
  percentTotal,
  shareInForce,
} from '../billing/bill-split';
import { easternDateKey } from '../billing/eastern-time';
import { parseMonth } from '../billing/statement-engine';
import {
  ContactsService,
  HAS_LINKED_PARENTS,
  PAYS_A_SHARE,
} from './contacts.service';

const TUTORING = 'Tutoring';
/** Staff and applicants: never part of a family. */
const HIRING_SERVICES = ['Hiring', 'Employment Inquiry'];
const MAX_RELATIONSHIP = 40;

const reject = (error: Error) => {
  Logger.error(error.message, error);
  return Promise.reject(error);
};

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/** 'YYYY-MM' as 'January 2027'. */
const monthName = (month: string): string =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

/** Links extra parents and guardians to a family (see guardian.model). */
@Injectable()
export class GuardiansService {
  constructor(private readonly contacts: ContactsService) {}

  /** The extra parents of a family, by name. */
  async list(mainId: string): Promise<GuardianView[]> {
    const linked = await this.linkedTo(mainId);
    const name = (g: GuardianView) => `${g.first_name} ${g.last_name}`;
    return linked
      .map((c) => ({
        id: text(c.id),
        first_name: text(c.first_name),
        last_name: text(c.last_name),
        email: text(c.email),
        phone_number: text(c.phone_number),
        relationship: text(c.relationship),
        billing_shares: this.sharesOf(c),
        family_emails: c.family_emails === true,
      }))
      .sort((a, b) => name(a).localeCompare(name(b)));
  }

  /** Links an existing contact to the family, or creates a new person in it. */
  async add(
    mainId: string,
    request: AddGuardianRequest,
  ): Promise<{ id: string }> {
    const relationship = this.relationshipOf(request?.relationship);
    const link: FamilyLink = {
      family_id: mainId,
      ...(relationship ? { relationship } : {}),
      ...(this.familyEmailsOf(request?.family_emails)
        ? { family_emails: true }
        : {}),
    };
    await this.assertMainParent(mainId);
    if (request?.contact_id) {
      await this.assertLinkable(mainId, request.contact_id);
      // A newsletter subscriber who joins a family is a tutoring contact now.
      await ContactsModel.update(
        { id: request.contact_id },
        { ...link, service: TUTORING },
      ).catch(reject);
      return { id: request.contact_id };
    }
    const details = Object.fromEntries(
      (['first_name', 'last_name', 'email', 'phone_number'] as const)
        .map((field) => [field, text(request?.[field])])
        .filter(([, value]) => value),
    ) as Partial<Contact>;
    if (!details.first_name && !details.last_name) {
      throw new BadRequestException('Enter a name.');
    }
    const { id } = await this.contacts.createContact(
      { ...details, service: TUTORING } as Contact,
      link,
    );
    return { id };
  }

  async update(
    mainId: string,
    guardianId: string,
    request: UpdateGuardianRequest,
  ): Promise<{ id: string }> {
    await this.assertInFamily(mainId, guardianId);
    // A cleared value is removed, not stored blank or false.
    const set: Partial<Contact> = {};
    const remove: string[] = [];
    if (request?.relationship !== undefined) {
      const relationship = this.relationshipOf(request.relationship);
      if (relationship) set.relationship = relationship;
      else remove.push('relationship');
    }
    if (request?.family_emails !== undefined) {
      if (this.familyEmailsOf(request.family_emails)) set.family_emails = true;
      else remove.push('family_emails');
    }
    const changes = {
      ...(Object.keys(set).length > 0 ? { $SET: set } : {}),
      ...(remove.length > 0 ? { $REMOVE: remove } : {}),
    };
    if (Object.keys(changes).length > 0) {
      await ContactsModel.update({ id: guardianId }, changes).catch(reject);
    }
    return { id: guardianId };
  }

  /**
   * Sets what someone pays of the family's bill from a month on, replacing
   * anything planned for that month or later. Earlier months keep the share
   * they were billed with, so a month that has closed, or that anyone has
   * already paid towards, cannot be changed.
   */
  async setShare(
    mainId: string,
    guardianId: string,
    request: BillingShare,
    now: Date = new Date(),
  ): Promise<{ id: string; billing_shares: BillingShare[] }> {
    const guardian = await this.assertInFamily(mainId, guardianId);
    const share = this.validShare(request);
    const from = share.from_month;
    if (from < easternDateKey(now).slice(0, 7)) {
      throw new BadRequestException(
        'That month has closed. Start the change this month or later.',
      );
    }
    const shares = this.sharesOf(guardian).filter((s) => s.from_month < from);
    if (share.value > 0 || shareInForce(shares, from)) shares.push(share);

    const others = (await this.linkedTo(mainId))
      .filter((c) => c.id !== guardianId)
      .map((c) => this.sharesOf(c));
    this.assertPercentages([shares, ...others], from);
    await this.assertUnpaidFrom(mainId, from);

    await ContactsModel.update(
      { id: guardianId },
      shares.length > 0
        ? { $SET: { billing_shares: shares } }
        : { $REMOVE: ['billing_shares'] },
    ).catch(reject);
    return { id: guardianId, billing_shares: shares };
  }

  /** Takes someone out of the family; their contact stays. */
  async remove(
    mainId: string,
    guardianId: string,
    now: Date = new Date(),
  ): Promise<{ id: string }> {
    const guardian = await this.assertInFamily(mainId, guardianId);
    const thisMonth = easternDateKey(now).slice(0, 7);
    if (hasShareFrom(guardian.billing_shares, thisMonth)) {
      throw new ConflictException(PAYS_A_SHARE);
    }
    await ContactsModel.update(
      { id: guardianId },
      {
        $REMOVE: [
          'family_id',
          'relationship',
          'billing_shares',
          'family_emails',
        ],
      },
    ).catch(reject);
    return { id: guardianId };
  }

  private async linkedTo(mainId: string): Promise<Contact[]> {
    return (await ContactsModel.scan({ family_id: { eq: mainId } })
      .all()
      .exec()
      .catch(reject)) as unknown as Contact[];
  }

  /** Someone's shares, oldest first. */
  private sharesOf(contact: Contact): BillingShare[] {
    return (contact.billing_shares ?? [])
      .map(({ from_month, kind, value }) => ({ from_month, kind, value }))
      .sort((a, b) => a.from_month.localeCompare(b.from_month));
  }

  private validShare(request: BillingShare): BillingShare {
    const { from_month, kind, value } = request ?? {};
    if (!parseMonth(from_month)) {
      throw new BadRequestException('from_month must be formatted YYYY-MM.');
    }
    if (kind !== 'percent' && kind !== 'fixed') {
      throw new BadRequestException('kind must be percent or fixed.');
    }
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      Number(value.toFixed(2)) !== value
    ) {
      throw new BadRequestException('value must be 0 or more, to the cent.');
    }
    return { from_month, kind, value };
  }

  /** From `from` on, no month may give away more than the whole bill. */
  private assertPercentages(family: BillingShare[][], from: string): void {
    const months = family
      .flat()
      .map((s) => s.from_month)
      .filter((month) => month > from);
    for (const month of [from, ...months]) {
      const inForce = family
        .map((shares) => shareInForce(shares, month))
        .filter((s): s is BillingShare => s !== null);
      if (percentTotal(inForce) > 100) {
        throw new BadRequestException(
          'The percentages would add up to more than 100.',
        );
      }
    }
  }

  private async assertUnpaidFrom(mainId: string, from: string): Promise<void> {
    const records = (await BillingModel.scan({ contact_id: { eq: mainId } })
      .all()
      .exec()
      .catch(reject)) as unknown as BillingRecord[];
    const paid = records
      .filter((r) => r.paid && r.period_start >= `${from}-01`)
      .map((r) => r.period_start.slice(0, 7))
      .sort();
    if (paid.length > 0) {
      throw new ConflictException(
        `A payment is already recorded for ${monthName(paid[paid.length - 1])}. Start the change in a later month.`,
      );
    }
  }

  private relationshipOf(value: unknown): string {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      throw new BadRequestException('relationship must be text.');
    }
    const relationship = text(value);
    if (relationship.length > MAX_RELATIONSHIP) {
      throw new BadRequestException(
        `relationship must be ${MAX_RELATIONSHIP} characters or fewer.`,
      );
    }
    return relationship;
  }

  /** Whether they also get the family's session notes; absent means no. */
  private familyEmailsOf(value: unknown): boolean {
    if (value !== undefined && typeof value !== 'boolean') {
      throw new BadRequestException('family_emails must be true or false.');
    }
    return value === true;
  }

  private async find(id: string): Promise<Contact | undefined> {
    return (await ContactsModel.get(id).catch(reject)) as unknown as
      | Contact
      | undefined;
  }

  private async mustFind(id: string): Promise<Contact> {
    const contact = await this.find(id);
    if (!contact) throw new NotFoundException('Contact not found.');
    if (HIRING_SERVICES.includes(contact.service)) {
      throw new BadRequestException(
        'Staff and applicants cannot be part of a family.',
      );
    }
    return contact;
  }

  /** One level only: a family is added to on its main parent. */
  private async assertMainParent(mainId: string): Promise<void> {
    const main = await this.mustFind(mainId);
    if (main.family_id) {
      throw new BadRequestException(
        'This person already belongs to a family. Add parents on the main parent’s page.',
      );
    }
  }

  private async assertLinkable(mainId: string, id: string): Promise<void> {
    if (id === mainId) {
      throw new BadRequestException(
        'This is already the family’s main parent.',
      );
    }
    const contact = await this.mustFind(id);
    if (contact.family_id) {
      throw new ConflictException(
        contact.family_id === mainId
          ? 'This person is already in the family.'
          : 'This person already belongs to another family.',
      );
    }
    const [students, linked] = await Promise.all([
      StudentsModel.scan({ contact_id: { eq: id } })
        .all()
        .exec()
        .catch(reject) as Promise<unknown[]>,
      this.list(id),
    ]);
    if (students.length > 0) {
      throw new ConflictException(
        'This contact has students of their own, so they cannot be added to another family.',
      );
    }
    if (linked.length > 0) throw new ConflictException(HAS_LINKED_PARENTS);
  }

  private async assertInFamily(
    mainId: string,
    guardianId: string,
  ): Promise<Contact> {
    const guardian = await this.find(guardianId);
    if (guardian?.family_id !== mainId) {
      throw new NotFoundException('This person is not in the family.');
    }
    return guardian;
  }
}
