import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { GuardiansService } from './guardians.service';
import { ContactsService } from './contacts.service';
import { ContactsModel } from '../models/contacts.model';
import { StudentsModel } from '../models/students.model';
import { Contact } from '../models/contact.model';
import { ModelMock, scanRejects, scanResolves } from '../../test/model-mock';

jest.mock('../models/contacts.model', () => ({
  ContactsModel: require('../../test/model-mock').makeModelMock(),
}));
jest.mock('../models/students.model', () => ({
  StudentsModel: require('../../test/model-mock').makeModelMock(),
}));

const Contacts = ContactsModel as unknown as ModelMock;
const Students = StudentsModel as unknown as ModelMock;

const contact = (over: Partial<Contact>): Contact =>
  ({ service: 'Tutoring', ...over }) as Contact;
const main = contact({ id: 'main', first_name: 'Ada', last_name: 'Byron' });
const extra = contact({
  id: 'extra',
  first_name: 'Will',
  last_name: 'King',
  email: 'will@example.com',
  phone_number: '5550001111',
  family_id: 'main',
  relationship: 'Father',
  address_line1: '1 Private Road',
});

describe('GuardiansService', () => {
  const contacts = { createContact: jest.fn() };
  let service: GuardiansService;
  let rows: Record<string, Contact>;

  const stored = (...list: Contact[]) => {
    rows = Object.fromEntries(list.map((c) => [c.id!, c]));
  };

  beforeEach(() => {
    jest.resetAllMocks();
    stored(main, extra);
    Contacts.get.mockImplementation((id: string) => Promise.resolve(rows[id]));
    Contacts.update.mockResolvedValue({});
    scanResolves(Contacts, []);
    scanResolves(Students, []);
    contacts.createContact.mockResolvedValue({ id: 'new' });
    service = new GuardiansService(contacts as unknown as ContactsService);
  });

  describe('list', () => {
    it('lists the linked parents by name, with only their contact details', async () => {
      scanResolves(Contacts, [
        extra,
        contact({ id: 'b', first_name: 'Bea', family_id: 'main' }),
      ]);
      await expect(service.list('main')).resolves.toEqual([
        {
          id: 'b',
          first_name: 'Bea',
          last_name: '',
          email: '',
          phone_number: '',
          relationship: '',
        },
        {
          id: 'extra',
          first_name: 'Will',
          last_name: 'King',
          email: 'will@example.com',
          phone_number: '5550001111',
          relationship: 'Father',
        },
      ]);
      expect(Contacts.scan).toHaveBeenCalledWith({ family_id: { eq: 'main' } });
    });

    it('rejects when the read fails', async () => {
      scanRejects(Contacts, new Error('scan boom'));
      await expect(service.list('main')).rejects.toThrow('scan boom');
    });
  });

  describe('add: a new person', () => {
    it('creates a tutoring contact linked to the family, from the known fields only', async () => {
      await expect(
        service.add('main', {
          first_name: ' Will ',
          last_name: 'King',
          email: ' will@example.com ',
          phone_number: '5550001111',
          relationship: ' Father ',
          hourly_rate: 99,
          family_id: 'elsewhere',
        } as never),
      ).resolves.toEqual({ id: 'new' });
      expect(contacts.createContact).toHaveBeenCalledWith(
        {
          first_name: 'Will',
          last_name: 'King',
          email: 'will@example.com',
          phone_number: '5550001111',
          service: 'Tutoring',
        },
        { family_id: 'main', relationship: 'Father' },
      );
    });

    it('leaves blank details out', async () => {
      await service.add('main', { last_name: 'King', email: '  ' });
      expect(contacts.createContact).toHaveBeenCalledWith(
        { last_name: 'King', service: 'Tutoring' },
        { family_id: 'main' },
      );
    });

    it('needs a name', async () => {
      await expect(
        service.add('main', { first_name: ' ', email: 'x@example.com' }),
      ).rejects.toThrow(new BadRequestException('Enter a name.'));
      await expect(service.add('main', undefined as never)).rejects.toThrow(
        'Enter a name.',
      );
      expect(contacts.createContact).not.toHaveBeenCalled();
    });

    it('refuses a relationship that is too long or not text', async () => {
      await expect(
        service.add('main', { first_name: 'A', relationship: 'x'.repeat(41) }),
      ).rejects.toThrow('relationship must be 40 characters or fewer.');
      await expect(
        service.add('main', { first_name: 'A', relationship: 7 as never }),
      ).rejects.toThrow('relationship must be text.');
      await service.add('main', {
        first_name: 'A',
        relationship: 'x'.repeat(40),
      });
      expect(contacts.createContact).toHaveBeenCalledTimes(1);
    });
  });

  describe('the family being added to', () => {
    it('must exist', async () => {
      await expect(service.add('missing', { first_name: 'A' })).rejects.toThrow(
        new NotFoundException('Contact not found.'),
      );
    });

    it('must be a main parent, not an extra one', async () => {
      await expect(service.add('extra', { first_name: 'A' })).rejects.toThrow(
        new BadRequestException(
          'This person already belongs to a family. Add parents on the main parent’s page.',
        ),
      );
    });

    it.each(['Hiring', 'Employment Inquiry'])(
      'cannot be staff or an applicant (%s)',
      async (kind) => {
        stored(contact({ id: 'main', service: kind }));
        await expect(service.add('main', { first_name: 'A' })).rejects.toThrow(
          'Staff and applicants cannot be part of a family.',
        );
      },
    );

    it('rejects when the read fails', async () => {
      Contacts.get.mockRejectedValue(new Error('get boom'));
      await expect(service.add('main', { first_name: 'A' })).rejects.toThrow(
        'get boom',
      );
    });
  });

  describe('add: an existing contact', () => {
    const other = contact({ id: 'other', first_name: 'Olive' });
    beforeEach(() => stored(main, other));

    it('links them as a tutoring contact, writing nothing else', async () => {
      await expect(
        service.add('main', {
          contact_id: 'other',
          relationship: 'Grandmother',
          first_name: 'Ignored',
        }),
      ).resolves.toEqual({ id: 'other' });
      expect(Contacts.update).toHaveBeenCalledWith(
        { id: 'other' },
        {
          family_id: 'main',
          relationship: 'Grandmother',
          service: 'Tutoring',
        },
      );
      expect(contacts.createContact).not.toHaveBeenCalled();
      expect(Students.scan).toHaveBeenCalledWith({
        contact_id: { eq: 'other' },
      });
      expect(Contacts.scan).toHaveBeenCalledWith({
        family_id: { eq: 'other' },
      });
    });

    const refused = async (error: Error) => {
      await expect(
        service.add('main', { contact_id: 'other' }),
      ).rejects.toThrow(error);
      expect(Contacts.update).not.toHaveBeenCalled();
    };

    it('refuses the main parent themselves', async () => {
      await expect(service.add('main', { contact_id: 'main' })).rejects.toThrow(
        'This is already the family’s main parent.',
      );
    });

    it('refuses an unknown contact', async () => {
      stored(main);
      await refused(new NotFoundException('Contact not found.'));
    });

    it('refuses staff', async () => {
      stored(main, { ...other, service: 'Hiring' });
      await refused(
        new BadRequestException(
          'Staff and applicants cannot be part of a family.',
        ),
      );
    });

    it('refuses someone already in this family, or in another', async () => {
      stored(main, { ...other, family_id: 'main' });
      await refused(
        new ConflictException('This person is already in the family.'),
      );
      stored(main, { ...other, family_id: 'elsewhere' });
      await refused(
        new ConflictException('This person already belongs to another family.'),
      );
    });

    it('refuses someone with students of their own', async () => {
      scanResolves(Students, [{ id: 's-1' }]);
      await refused(
        new ConflictException(
          'This contact has students of their own, so they cannot be added to another family.',
        ),
      );
    });

    it('refuses someone with linked parents of their own', async () => {
      scanResolves(Contacts, [{ id: 'g-1' }]);
      await refused(
        new ConflictException(
          'This contact has parents or guardians linked to them. Remove those links first.',
        ),
      );
    });

    it('rejects when a read or the write fails', async () => {
      Contacts.update.mockRejectedValue(new Error('update boom'));
      await expect(
        service.add('main', { contact_id: 'other' }),
      ).rejects.toThrow('update boom');
      scanRejects(Students, new Error('scan boom'));
      await expect(
        service.add('main', { contact_id: 'other' }),
      ).rejects.toThrow('scan boom');
    });
  });

  describe('update', () => {
    it('changes the relationship', async () => {
      await expect(
        service.update('main', 'extra', { relationship: ' Stepfather ' }),
      ).resolves.toEqual({ id: 'extra' });
      expect(Contacts.update).toHaveBeenCalledWith(
        { id: 'extra' },
        { $SET: { relationship: 'Stepfather' } },
      );
    });

    it('clears it when blank', async () => {
      await service.update('main', 'extra', { relationship: '' });
      expect(Contacts.update).toHaveBeenCalledWith(
        { id: 'extra' },
        { $REMOVE: ['relationship'] },
      );
    });

    it('writes nothing when no relationship is sent', async () => {
      await expect(service.update('main', 'extra', {})).resolves.toEqual({
        id: 'extra',
      });
      await service.update('main', 'extra', undefined as never);
      expect(Contacts.update).not.toHaveBeenCalled();
    });

    it('refuses someone who is not in this family', async () => {
      await expect(
        service.update('other', 'extra', { relationship: 'X' }),
      ).rejects.toThrow(
        new NotFoundException('This person is not in the family.'),
      );
      await expect(
        service.update('main', 'missing', { relationship: 'X' }),
      ).rejects.toThrow('This person is not in the family.');
      expect(Contacts.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('unlinks and keeps the contact', async () => {
      await expect(service.remove('main', 'extra')).resolves.toEqual({
        id: 'extra',
      });
      expect(Contacts.update).toHaveBeenCalledWith(
        { id: 'extra' },
        { $REMOVE: ['family_id', 'relationship'] },
      );
      expect(Contacts.delete).not.toHaveBeenCalled();
    });

    it('refuses someone who is not in this family', async () => {
      await expect(service.remove('other', 'extra')).rejects.toThrow(
        'This person is not in the family.',
      );
      expect(Contacts.update).not.toHaveBeenCalled();
    });
  });
});
