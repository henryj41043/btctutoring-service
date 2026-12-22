import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ContactsModel } from '../models/contacts.model';
import { StudentsModel } from '../models/students.model';
import { Contact } from '../models/contact.model';
import {
  AddGuardianRequest,
  FamilyLink,
  GuardianView,
  UpdateGuardianRequest,
} from '../models/guardian.model';
import { ContactsService, HAS_LINKED_PARENTS } from './contacts.service';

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

/** Links extra parents and guardians to a family (see guardian.model). */
@Injectable()
export class GuardiansService {
  constructor(private readonly contacts: ContactsService) {}

  /** The extra parents of a family, by name. */
  async list(mainId: string): Promise<GuardianView[]> {
    const linked = (await ContactsModel.scan({ family_id: { eq: mainId } })
      .all()
      .exec()
      .catch(reject)) as unknown as Contact[];
    const name = (g: GuardianView) => `${g.first_name} ${g.last_name}`;
    return linked
      .map((c) => ({
        id: text(c.id),
        first_name: text(c.first_name),
        last_name: text(c.last_name),
        email: text(c.email),
        phone_number: text(c.phone_number),
        relationship: text(c.relationship),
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
    if (request?.relationship !== undefined) {
      const relationship = this.relationshipOf(request.relationship);
      await ContactsModel.update(
        { id: guardianId },
        relationship
          ? { $SET: { relationship } }
          : { $REMOVE: ['relationship'] },
      ).catch(reject);
    }
    return { id: guardianId };
  }

  /** Takes someone out of the family; their contact stays. */
  async remove(mainId: string, guardianId: string): Promise<{ id: string }> {
    await this.assertInFamily(mainId, guardianId);
    await ContactsModel.update(
      { id: guardianId },
      { $REMOVE: ['family_id', 'relationship'] },
    ).catch(reject);
    return { id: guardianId };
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
  ): Promise<void> {
    const guardian = await this.find(guardianId);
    if (guardian?.family_id !== mainId) {
      throw new NotFoundException('This person is not in the family.');
    }
  }
}
