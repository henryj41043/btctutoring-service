import { Test, TestingModule } from '@nestjs/testing';
import express from 'express';
import { ContactsController } from './contacts.controller';
import { ContactsService } from './contacts.service';
import { User } from '../models/user.model';
import { Contact } from '../models/contact.model';

const admin: User = {
  username: 'admin',
  email: 'admin@example.com',
  groups: ['Admins'],
  contact: 'contact-admin',
};
const tutor: User = {
  username: 'tutor',
  email: 'tutor@example.com',
  groups: ['Tutors'],
  contact: 'contact-tutor',
};

const groupless: User = {
  username: 'nogroups',
  email: 'nogroups@example.com',
  groups: undefined as unknown as string[],
  contact: 'c-nogroups',
};
const lead: User = {
  username: 'lead',
  email: 'lead@example.com',
  groups: ['LeadTutors'],
  contact: 'c-lead',
};
const reqAs = (user: User): express.Request =>
  ({ user }) as unknown as express.Request;

const contact = { id: 'contact-1', first_name: 'Ada' } as Contact;

describe('ContactsController', () => {
  let controller: ContactsController;
  let service: jest.Mocked<ContactsService>;

  beforeEach(async () => {
    const serviceMock: Partial<jest.Mocked<ContactsService>> = {
      getContact: jest.fn(),
      getContacts: jest.fn(),
      getStaffContacts: jest.fn(),
      getContactsSummary: jest.fn(),
      createContact: jest.fn(),
      updateContact: jest.fn(),
      updateOwnAvailability: jest.fn(),
      deleteContact: jest.fn(),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ContactsController],
      providers: [{ provide: ContactsService, useValue: serviceMock }],
    }).compile();
    controller = module.get(ContactsController);
    service = module.get(ContactsService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('getContacts', () => {
    it('admin with id fetches a single contact', async () => {
      service.getContact.mockResolvedValue([contact] as never);
      await controller.getContacts(reqAs(admin), 'contact-1', '', '');
      expect(service.getContact).toHaveBeenCalledWith('contact-1');
    });

    it('admin without id lists all contacts', async () => {
      service.getContacts.mockResolvedValue([contact] as never);
      await controller.getContacts(reqAs(admin), '', '', '');
      expect(service.getContacts).toHaveBeenCalled();
    });

    it('admin with view=summary lists the lean projection', async () => {
      await controller.getContacts(reqAs(admin), '', '', 'summary');
      expect(service.getContactsSummary).toHaveBeenCalled();
      expect(service.getContacts).not.toHaveBeenCalled();
    });

    it('admin with staff=true lists staff contacts only', async () => {
      await controller.getContacts(reqAs(admin), '', 'true', '');
      expect(service.getStaffContacts).toHaveBeenCalled();
      expect(service.getContacts).not.toHaveBeenCalled();
    });

    it('a non-true staff value falls through to the full list', async () => {
      await controller.getContacts(reqAs(admin), '', 'yes', '');
      expect(service.getContacts).toHaveBeenCalled();
      expect(service.getStaffContacts).not.toHaveBeenCalled();
    });

    it('never returns the mailing address to a non-admin (own record included)', async () => {
      service.getContact.mockResolvedValue([
        {
          id: 'contact-tutor',
          first_name: 'Tess',
          address_line1: '1 Main St',
          address_line2: 'Apt 2',
          city: 'Scranton',
          state: 'PA',
          zip: '18503',
        },
      ] as never);
      const res = (await controller.getContacts(
        reqAs(tutor),
        'contact-tutor',
        '',
        '',
      )) as Record<string, unknown>[];
      expect(res).toEqual([{ id: 'contact-tutor', first_name: 'Tess' }]);
    });

    it('strips the address from a dynamoose item via toJSON', async () => {
      service.getContact.mockResolvedValue([
        {
          toJSON: () => ({
            id: 'contact-tutor',
            city: 'Scranton',
            zip: '18503',
          }),
        },
      ] as never);
      const res = (await controller.getContacts(
        reqAs(tutor),
        'contact-tutor',
        '',
        '',
      )) as Record<string, unknown>[];
      expect(res).toEqual([{ id: 'contact-tutor' }]);
    });

    it('returns the mailing address to an admin', async () => {
      const full = [{ id: 'c-1', address_line1: '1 Main St', zip: '18503' }];
      service.getContact.mockResolvedValue(full as never);
      const res = await controller.getContacts(reqAs(admin), 'c-1', '', '');
      expect(res).toBe(full);
    });

    it('non-admin may fetch their own contact', async () => {
      service.getContact.mockResolvedValue([contact] as never);
      await controller.getContacts(reqAs(tutor), 'contact-tutor', '', '');
      expect(service.getContact).toHaveBeenCalledWith('contact-tutor');
    });

    it('a groupless user with staff=true is rejected, not crashed', async () => {
      await expect(
        controller.getContacts(reqAs(groupless), '', 'true', ''),
      ).rejects.toThrow('Unauthorized');
      expect(service.getStaffContacts).not.toHaveBeenCalled();
    });

    it('a tutor with staff=true gets a names-only staff list', async () => {
      service.getStaffContacts.mockResolvedValue([
        {
          id: 'c-1',
          first_name: 'Tess',
          last_name: 'Tutor',
          email: 'tess@example.com',
          hourly_rate: 45,
        },
      ] as never);
      const result = await controller.getContacts(reqAs(tutor), '', 'true', '');
      // Names only — pay rates and contact details never reach tutors.
      expect(result).toEqual([
        { id: 'c-1', first_name: 'Tess', last_name: 'Tutor' },
      ]);
    });

    it('a lead tutor with staff=true gets the same names-only list', async () => {
      service.getStaffContacts.mockResolvedValue([
        {
          id: 'c-1',
          first_name: 'Tess',
          last_name: 'Tutor',
          hourly_rate: 45,
        },
      ] as never);
      const result = await controller.getContacts(reqAs(lead), '', 'true', '');
      expect(result).toEqual([
        { id: 'c-1', first_name: 'Tess', last_name: 'Tutor' },
      ]);
    });

    it('non-admin requesting another contact is unauthorized', async () => {
      await expect(
        controller.getContacts(reqAs(tutor), 'contact-1', '', ''),
      ).rejects.toThrow('Unauthorized');
      expect(service.getContact).not.toHaveBeenCalled();
    });

    it('non-admin without id is unauthorized', async () => {
      await expect(
        controller.getContacts(reqAs(tutor), '', '', ''),
      ).rejects.toThrow('Unauthorized');
    });

    it('treats a missing groups array as non-admin', async () => {
      const noGroups = { ...tutor, groups: undefined } as unknown as User;
      await expect(
        controller.getContacts(reqAs(noGroups), 'contact-1', '', ''),
      ).rejects.toThrow('Unauthorized');
    });
  });

  describe('createContact', () => {
    it('admin creates a contact', async () => {
      service.createContact.mockResolvedValue({
        id: 'x',
        message: 'ok',
      } as never);
      await controller.createContact(reqAs(admin), contact);
      expect(service.createContact).toHaveBeenCalledWith(contact);
    });

    it('non-admin is unauthorized', async () => {
      await expect(
        controller.createContact(reqAs(tutor), contact),
      ).rejects.toThrow('Unauthorized');
      expect(service.createContact).not.toHaveBeenCalled();
    });

    it('treats a missing groups array as non-admin', async () => {
      const noGroups = { ...tutor, groups: undefined } as unknown as User;
      await expect(
        controller.createContact(reqAs(noGroups), contact),
      ).rejects.toThrow('Unauthorized');
    });
  });

  describe('updateContact', () => {
    it('admin updates a contact', async () => {
      service.updateContact.mockResolvedValue(contact as never);
      await controller.updateContact(reqAs(admin), contact);
      expect(service.updateContact).toHaveBeenCalledWith(contact);
    });

    it('non-admin is unauthorized', async () => {
      await expect(
        controller.updateContact(reqAs(tutor), contact),
      ).rejects.toThrow('Unauthorized');
    });

    it('treats a missing groups array as non-admin', async () => {
      const noGroups = { ...tutor, groups: undefined } as unknown as User;
      await expect(
        controller.updateContact(reqAs(noGroups), contact),
      ).rejects.toThrow('Unauthorized');
    });
  });

  describe('updateOwnAvailability', () => {
    const availability = [
      { days: ['MONDAY'], start_time: '16:00', end_time: '20:00' },
    ];

    it.each([
      ['a tutor', tutor],
      ['a lead tutor', lead],
      [
        'the head tutor',
        { ...lead, groups: ['HeadTutors'], contact: 'c-head' },
      ],
    ])('%s saves their OWN availability', async (_name, user) => {
      service.updateOwnAvailability.mockResolvedValue({
        id: user.contact,
        availability,
      } as never);
      await expect(
        controller.updateOwnAvailability(reqAs(user), { availability }),
      ).resolves.toEqual({ id: user.contact, availability });
      // The record is the caller's own: the id comes from the token.
      expect(service.updateOwnAvailability).toHaveBeenCalledWith(
        user.contact,
        availability,
      );
    });

    it('ignores any contact id in the request body', async () => {
      service.updateOwnAvailability.mockResolvedValue({} as never);
      await controller.updateOwnAvailability(reqAs(tutor), {
        availability,
        id: 'someone-else',
      } as never);
      expect(service.updateOwnAvailability).toHaveBeenCalledWith(
        'contact-tutor',
        availability,
      );
    });

    it('passes a missing body through for the service to refuse', async () => {
      service.updateOwnAvailability.mockResolvedValue({} as never);
      await controller.updateOwnAvailability(reqAs(tutor), undefined as never);
      expect(service.updateOwnAvailability).toHaveBeenCalledWith(
        'contact-tutor',
        undefined,
      );
    });

    it.each([
      ['an admin (uses the full update)', admin],
      ['support staff', { ...tutor, groups: ['SupportStaff'] }],
      ['a user in no group', { ...tutor, groups: [] }],
      ['a user without a groups array', { ...tutor, groups: undefined }],
      ['a tutor without a contact record', { ...tutor, contact: '' }],
    ])('refuses %s', async (_name, user) => {
      await expect(
        controller.updateOwnAvailability(reqAs(user as unknown as User), {
          availability,
        }),
      ).rejects.toThrow('Unauthorized');
      expect(service.updateOwnAvailability).not.toHaveBeenCalled();
    });
  });

  describe('deleteContact', () => {
    it('admin deletes a contact', async () => {
      service.deleteContact.mockResolvedValue({
        id: 'contact-1',
        message: 'ok',
      } as never);
      await controller.deleteContact(reqAs(admin), 'contact-1');
      expect(service.deleteContact).toHaveBeenCalledWith('contact-1');
    });

    it('non-admin is unauthorized', async () => {
      await expect(
        controller.deleteContact(reqAs(tutor), 'contact-1'),
      ).rejects.toThrow('Unauthorized');
    });

    it('treats a missing groups array as non-admin', async () => {
      const noGroups = { ...tutor, groups: undefined } as unknown as User;
      await expect(
        controller.deleteContact(reqAs(noGroups), 'contact-1'),
      ).rejects.toThrow('Unauthorized');
    });
  });
});
