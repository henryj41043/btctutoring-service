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
import { BillingModel } from '../models/billing.model';
import { ModelMock, scanRejects, scanResolves } from '../../test/model-mock';

jest.mock('../models/contacts.model', () => ({
  ContactsModel: require('../../test/model-mock').makeModelMock(),
}));
jest.mock('../models/students.model', () => ({
  StudentsModel: require('../../test/model-mock').makeModelMock(),
}));

jest.mock('../models/billing.model', () => ({
  BillingModel: require('../../test/model-mock').makeModelMock(),
}));

const Billing = BillingModel as unknown as ModelMock;
const Contacts = ContactsModel as unknown as ModelMock;
const Students = StudentsModel as unknown as ModelMock;

const contact = (over: Partial<Contact>): Contact =>
  ({ service: 'Tutoring', ...over }) as Contact;
// Dec 22 2026, mid-morning Eastern: December is the current month.
const NOW = new Date('2026-12-22T15:00:00Z');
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
    scanResolves(Billing, []);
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
          billing_shares: [],
          family_emails: false,
        },
        {
          id: 'extra',
          first_name: 'Will',
          last_name: 'King',
          email: 'will@example.com',
          phone_number: '5550001111',
          relationship: 'Father',
          billing_shares: [],
          family_emails: false,
        },
      ]);
      expect(Contacts.scan).toHaveBeenCalledWith({ family_id: { eq: 'main' } });
    });

    it('says who also gets the family’s session notes', async () => {
      scanResolves(Contacts, [{ ...extra, family_emails: true }]);
      const [listed] = await service.list('main');
      expect(listed.family_emails).toBe(true);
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

    it('can have the new person also get the session notes', async () => {
      await service.add('main', { first_name: 'Will', family_emails: true });
      expect(contacts.createContact).toHaveBeenLastCalledWith(
        { first_name: 'Will', service: 'Tutoring' },
        { family_id: 'main', family_emails: true },
      );
      await service.add('main', { first_name: 'Will', family_emails: false });
      expect(contacts.createContact).toHaveBeenLastCalledWith(
        { first_name: 'Will', service: 'Tutoring' },
        { family_id: 'main' },
      );
    });

    it('refuses a session-notes choice that is not true or false', async () => {
      await expect(
        service.add('main', {
          first_name: 'Will',
          family_emails: 'yes',
        } as never),
      ).rejects.toThrow(
        new BadRequestException('family_emails must be true or false.'),
      );
      expect(contacts.createContact).not.toHaveBeenCalled();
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

    it('can have them also get the session notes', async () => {
      await service.add('main', { contact_id: 'other', family_emails: true });
      expect(Contacts.update).toHaveBeenCalledWith(
        { id: 'other' },
        { family_id: 'main', family_emails: true, service: 'Tutoring' },
      );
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

    it('turns the session notes on and off for them', async () => {
      await service.update('main', 'extra', { family_emails: true });
      expect(Contacts.update).toHaveBeenLastCalledWith(
        { id: 'extra' },
        { $SET: { family_emails: true } },
      );
      await service.update('main', 'extra', { family_emails: false });
      expect(Contacts.update).toHaveBeenLastCalledWith(
        { id: 'extra' },
        { $REMOVE: ['family_emails'] },
      );
    });

    it('changes both in one write', async () => {
      await service.update('main', 'extra', {
        relationship: 'Aunt',
        family_emails: false,
      });
      await service.update('main', 'extra', {
        relationship: '',
        family_emails: true,
      });
      expect(Contacts.update.mock.calls).toEqual([
        [
          { id: 'extra' },
          { $SET: { relationship: 'Aunt' }, $REMOVE: ['family_emails'] },
        ],
        [
          { id: 'extra' },
          { $SET: { family_emails: true }, $REMOVE: ['relationship'] },
        ],
      ]);
    });

    it('refuses a session-notes choice that is not true or false', async () => {
      await expect(
        service.update('main', 'extra', { family_emails: 1 } as never),
      ).rejects.toThrow('family_emails must be true or false.');
      expect(Contacts.update).not.toHaveBeenCalled();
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
        {
          $REMOVE: [
            'family_id',
            'relationship',
            'billing_shares',
            'family_emails',
          ],
        },
      );
      expect(Contacts.delete).not.toHaveBeenCalled();
    });

    it('refuses someone who still pays part of the bill', async () => {
      const paying = (from_month: string, value: number) =>
        stored(main, {
          ...extra,
          billing_shares: [
            { from_month: '2026-01', kind: 'percent', value: 50 },
            { from_month, kind: 'percent', value },
          ],
        });
      paying('2027-02', 0);
      await expect(service.remove('main', 'extra', NOW)).rejects.toThrow(
        new ConflictException(
          'This person pays part of the family’s bill. End their share first.',
        ),
      );
      expect(Contacts.update).not.toHaveBeenCalled();
      paying('2026-12', 0);
      await service.remove('main', 'extra', NOW);
      expect(Contacts.update).toHaveBeenCalledTimes(1);
    });

    it('refuses someone who is not in this family', async () => {
      await expect(service.remove('other', 'extra')).rejects.toThrow(
        'This person is not in the family.',
      );
      expect(Contacts.update).not.toHaveBeenCalled();
    });
  });

  describe('setShare', () => {
    const share = (
      from_month: string,
      value: number,
      kind: 'percent' | 'fixed' = 'percent',
    ) => ({ from_month, kind, value });
    const set = (request: unknown) =>
      service.setShare('main', 'extra', request as never, NOW);
    const family = (own: object[], other: object[] = []) => {
      const people = [
        { ...extra, billing_shares: own } as Contact,
        contact({
          id: 'gran',
          family_id: 'main',
          billing_shares: other as never,
        }),
      ];
      stored(main, ...people);
      scanResolves(Contacts, people);
    };

    it('starts a share from a month', async () => {
      await expect(set(share('2026-12', 50))).resolves.toEqual({
        id: 'extra',
        billing_shares: [share('2026-12', 50)],
      });
      expect(Contacts.update).toHaveBeenCalledWith(
        { id: 'extra' },
        { $SET: { billing_shares: [share('2026-12', 50)] } },
      );
      expect(Billing.scan).toHaveBeenCalledWith({ contact_id: { eq: 'main' } });
    });

    it('keeps earlier months and replaces everything from the month on', async () => {
      family([
        share('2026-09', 25),
        share('2027-01', 30),
        share('2027-03', 40),
      ]);
      const res = await set({ ...share('2027-01', 120.5, 'fixed'), junk: 1 });
      expect(res.billing_shares).toEqual([
        share('2026-09', 25),
        share('2027-01', 120.5, 'fixed'),
      ]);
    });

    it('0 ends a share, and is not stored for someone without one', async () => {
      family([share('2026-09', 25)]);
      expect((await set(share('2027-01', 0))).billing_shares).toEqual([
        share('2026-09', 25),
        share('2027-01', 0),
      ]);
      family([share('2027-01', 25)]);
      expect((await set(share('2027-01', 0))).billing_shares).toEqual([]);
      expect(Contacts.update).toHaveBeenLastCalledWith(
        { id: 'extra' },
        { $REMOVE: ['billing_shares'] },
      );
    });

    it.each([
      [undefined, 'from_month must be formatted YYYY-MM.'],
      [share('2026-13', 5), 'from_month must be formatted YYYY-MM.'],
      [
        { ...share('2027-01', 5), kind: 'half' },
        'kind must be percent or fixed.',
      ],
      [share('2027-01', -1), 'value must be 0 or more, to the cent.'],
      [share('2027-01', NaN), 'value must be 0 or more, to the cent.'],
      [share('2027-01', 33.333), 'value must be 0 or more, to the cent.'],
      [
        { ...share('2027-01', 5), value: '5' },
        'value must be 0 or more, to the cent.',
      ],
      [
        share('2027-01', 100.5),
        'The percentages would add up to more than 100.',
      ],
    ])('refuses %j', async (request, message) => {
      await expect(set(request)).rejects.toThrow(
        new BadRequestException(message),
      );
      expect(Contacts.update).not.toHaveBeenCalled();
    });

    it('accepts any amount to the cent', async () => {
      for (const value of [0.07, 1.1, 8.2, 33.33, 125.31, 1234.56]) {
        await set(share('2027-01', value, 'fixed'));
      }
      expect(Contacts.update).toHaveBeenCalledTimes(6);
    });

    it('counts the other parents’ percentages in every month from then on', async () => {
      family([], [share('2026-09', 50)]);
      await set(share('2027-01', 50));
      await expect(set(share('2027-01', 50.01))).rejects.toThrow(
        'The percentages would add up to more than 100.',
      );
      // Only too much once the other parent's later share begins.
      family([], [share('2027-04', 60)]);
      await expect(set(share('2027-01', 50))).rejects.toThrow(
        'The percentages would add up to more than 100.',
      );
      // One that ended before does not count.
      family([], [share('2026-09', 60), share('2027-01', 0)]);
      await set(share('2027-01', 50));
      expect(Contacts.update).toHaveBeenCalledTimes(2);
    });

    it('refuses a month that has closed', async () => {
      await expect(set(share('2026-11', 50))).rejects.toThrow(
        new BadRequestException(
          'That month has closed. Start the change this month or later.',
        ),
      );
    });

    it('refuses a month with a payment already recorded, for any payer', async () => {
      const paid = (period_start: string, over: object = {}) => ({
        contact_id: 'main',
        period_start,
        paid: true,
        ...over,
      });
      scanResolves(Billing, [
        paid('2026-12-01'),
        paid('2027-01-15', { payer_id: 'gran' }),
        paid('2027-02-01', { paid: false }),
        { id: 'stmt#main#2026-11', contact_id: 'main' },
      ]);
      await expect(set(share('2026-12', 50))).rejects.toThrow(
        new ConflictException(
          'A payment is already recorded for January 2027. Start the change in a later month.',
        ),
      );
      expect(Contacts.update).not.toHaveBeenCalled();
      await set(share('2027-02', 50));
      expect(Contacts.update).toHaveBeenCalledTimes(1);
    });

    it('refuses someone who is not in this family', async () => {
      await expect(
        service.setShare('other', 'extra', share('2027-01', 50), NOW),
      ).rejects.toThrow('This person is not in the family.');
    });

    it('rejects when the payments cannot be read', async () => {
      scanRejects(Billing, new Error('scan boom'));
      await expect(set(share('2027-01', 50))).rejects.toThrow('scan boom');
      expect(Contacts.update).not.toHaveBeenCalled();
    });
  });
});
