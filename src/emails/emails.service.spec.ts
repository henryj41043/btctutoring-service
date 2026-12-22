import { Test, TestingModule } from '@nestjs/testing';
import {
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { EmailsService } from './emails.service';
import { EmailsModel } from '../models/emails.model';
import { ContactsModel } from '../models/contacts.model';
import { EmailEntry } from '../models/email-entry.model';
import { ModelMock, scanRejects, scanResolves } from '../../test/model-mock';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

jest.mock('../models/emails.model', () => ({
  EmailsModel: require('../../test/model-mock').makeModelMock(),
}));
jest.mock('../models/contacts.model', () => ({
  ContactsModel: require('../../test/model-mock').makeModelMock(),
}));
// getSignedUrl is a bare function (not a client method), so aws-sdk-client-mock
// can't intercept it — module-mock it instead.
jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn(),
}));

const Model = EmailsModel as unknown as ModelMock;
const Contacts = ContactsModel as unknown as ModelMock;
const signedUrl = getSignedUrl as jest.Mock;

const entry = (overrides: Partial<EmailEntry> = {}): EmailEntry =>
  ({
    id: 'hash-1',
    status: 'matched',
    contact_id: 'c-1',
    from_email: 'jane@example.com',
    subject: 'Schedule change',
    sent_at: '2026-08-04T13:12:00Z',
    received_at: '2026-08-04T14:00:00Z',
    body_text: 'Can we move to Friday?',
    s3_key: 'inbound/abc123',
    match_method: 'inline',
    ...overrides,
  }) as EmailEntry;

describe('EmailsService', () => {
  let service: EmailsService;

  beforeEach(async () => {
    process.env.EMAIL_BUCKET = 'test-bucket';
    const module: TestingModule = await Test.createTestingModule({
      providers: [EmailsService],
    }).compile();
    service = module.get<EmailsService>(EmailsService);
  });

  afterEach(() => {
    delete process.env.EMAIL_BUCKET;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getEmailsByContact', () => {
    it('scans matched entries for the contact, newest original first', async () => {
      const older = entry({ id: 'old', sent_at: '2026-08-01T10:00:00Z' });
      const newer = entry({ id: 'new', sent_at: '2026-08-05T10:00:00Z' });
      scanResolves(Model, [older, newer]);
      await expect(service.getEmailsByContact('c-1')).resolves.toEqual([
        newer,
        older,
      ]);
      expect(Model.scan).toHaveBeenCalledWith({
        contact_id: { eq: 'c-1' },
        status: { eq: 'matched' },
      });
    });

    it('returns a conversation with its participants and message count', async () => {
      const thread = entry({
        id: 'thread',
        is_thread: true,
        message_count: 3,
        participants: [
          { email: 'jane@example.com', name: 'Jane Parent' },
          { email: 'admin@btc.test' },
        ],
      });
      scanResolves(Model, [thread]);
      await expect(service.getEmailsByContact('c-1')).resolves.toEqual([
        thread,
      ]);
    });

    it('falls back to received_at when sent_at is missing', async () => {
      const noSent = entry({
        id: 'no-sent',
        sent_at: undefined,
        received_at: '2026-08-06T10:00:00Z',
      });
      const sent = entry({ id: 'sent', sent_at: '2026-08-05T10:00:00Z' });
      const bare = entry({
        id: 'bare',
        sent_at: undefined,
        received_at: undefined,
      });
      scanResolves(Model, [bare, sent, noSent]);
      await expect(service.getEmailsByContact('c-1')).resolves.toEqual([
        noSent,
        sent,
        bare,
      ]);
    });

    it('propagates scan errors', async () => {
      scanRejects(Model, new Error('ddb down'));
      await expect(service.getEmailsByContact('c-1')).rejects.toThrow(
        'ddb down',
      );
    });

    it('keeps dateless entries stable relative to each other', async () => {
      const bare1 = entry({
        id: 'bare1',
        sent_at: undefined,
        received_at: undefined,
      });
      const bare2 = entry({
        id: 'bare2',
        sent_at: undefined,
        received_at: undefined,
      });
      scanResolves(Model, [bare1, bare2]);
      await expect(service.getEmailsByContact('c-1')).resolves.toEqual([
        bare1,
        bare2,
      ]);
    });
  });

  describe('getUnmatchedEmails', () => {
    it('scans the unmatched queue newest first', async () => {
      const a = entry({
        id: 'a',
        status: 'unmatched',
        sent_at: undefined,
        received_at: '2026-08-01T10:00:00Z',
      });
      const b = entry({
        id: 'b',
        status: 'unmatched',
        sent_at: undefined,
        received_at: '2026-08-02T10:00:00Z',
      });
      scanResolves(Model, [a, b]);
      await expect(service.getUnmatchedEmails()).resolves.toEqual([b, a]);
      expect(Model.scan).toHaveBeenCalledWith({ status: { eq: 'unmatched' } });
    });

    it('propagates scan errors', async () => {
      scanRejects(Model, new Error('boom'));
      await expect(service.getUnmatchedEmails()).rejects.toThrow('boom');
    });
  });

  describe('assignEmail', () => {
    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date('2026-08-17T15:00:00Z'));
      Contacts.get.mockReset();
      Contacts.get.mockResolvedValue({ id: 'c-9' });
    });
    afterEach(() => jest.useRealTimers());

    it('files an email assigned to an extra parent under their family', async () => {
      Model.get.mockResolvedValue(
        entry({ status: 'unmatched', contact_id: undefined }),
      );
      Model.update.mockResolvedValue(entry());
      Contacts.get.mockResolvedValue({ id: 'c-9', family_id: 'c-main' });
      await service.assignEmail('hash-1', 'c-9', 'admin-user');
      expect(Contacts.get).toHaveBeenCalledWith('c-9');
      expect(Model.update).toHaveBeenCalledWith(
        { id: 'hash-1' },
        expect.objectContaining({ contact_id: 'c-main', status: 'matched' }),
      );
    });

    it('still files on a contact that cannot be found', async () => {
      Model.get.mockResolvedValue(entry({ status: 'unmatched' }));
      Model.update.mockResolvedValue(entry());
      Contacts.get.mockResolvedValue(undefined);
      await service.assignEmail('hash-1', 'c-gone', 'admin-user');
      expect(Model.update).toHaveBeenCalledWith(
        { id: 'hash-1' },
        expect.objectContaining({ contact_id: 'c-gone' }),
      );
    });

    it('propagates a failed contact lookup without updating', async () => {
      Model.get.mockResolvedValue(entry({ status: 'unmatched' }));
      Model.update.mockReset();
      Contacts.get.mockRejectedValue(new Error('contacts down'));
      await expect(
        service.assignEmail('hash-1', 'c-9', 'admin'),
      ).rejects.toThrow('contacts down');
      expect(Model.update).not.toHaveBeenCalled();
    });

    it('re-assigns an already-matched entry to a different contact (the Move action)', async () => {
      // A tutor's email auto-filed on the TUTOR's page moves to the family's.
      Model.get.mockResolvedValue(
        entry({ status: 'matched', contact_id: 'c-tutor' }),
      );
      Model.update.mockResolvedValue(entry());
      await service.assignEmail('hash-1', 'c-family', 'admin-user');
      expect(Model.update).toHaveBeenCalledWith(
        { id: 'hash-1' },
        expect.objectContaining({
          contact_id: 'c-family',
          status: 'matched',
          assigned_by: 'admin-user',
        }),
      );
    });

    it('files the entry on the contact with resolver provenance', async () => {
      Model.get.mockResolvedValue(
        entry({ status: 'unmatched', contact_id: undefined }),
      );
      Model.update.mockResolvedValue(entry());
      await service.assignEmail('hash-1', 'c-9', 'admin-user');
      expect(Model.update).toHaveBeenCalledWith(
        { id: 'hash-1' },
        {
          contact_id: 'c-9',
          status: 'matched',
          assigned_by: 'admin-user',
          assigned_at: '2026-08-17T15:00:00.000Z',
        },
      );
    });

    it('404s on a missing entry without updating', async () => {
      Model.get.mockResolvedValue(undefined);
      await expect(service.assignEmail('nope', 'c-9', 'admin')).rejects.toThrow(
        NotFoundException,
      );
      expect(Model.update).not.toHaveBeenCalled();
    });

    it('propagates update errors', async () => {
      Model.get.mockResolvedValue(entry());
      Model.update.mockRejectedValue(new Error('update failed'));
      await expect(
        service.assignEmail('hash-1', 'c-9', 'admin'),
      ).rejects.toThrow('update failed');
    });

    it('propagates lookup errors', async () => {
      Model.get.mockRejectedValue(new Error('get failed'));
      await expect(
        service.assignEmail('hash-1', 'c-9', 'admin'),
      ).rejects.toThrow('get failed');
    });
  });

  describe('getRejectedEmails', () => {
    it('scans the refused forwards, newest first', async () => {
      const older = entry({
        id: 'r-old',
        status: 'rejected',
        rejected_reason: 'unknown_sender',
        sent_at: '2026-08-01T10:00:00Z',
      });
      const newer = entry({
        id: 'r-new',
        status: 'rejected',
        rejected_reason: 'spam',
        sent_at: '2026-08-05T10:00:00Z',
      });
      scanResolves(Model, [older, newer]);
      await expect(service.getRejectedEmails()).resolves.toEqual([
        newer,
        older,
      ]);
      expect(Model.scan).toHaveBeenCalledWith({ status: { eq: 'rejected' } });
    });

    it('rejects when the scan fails', async () => {
      scanRejects(Model, new Error('scan boom'));
      await expect(service.getRejectedEmails()).rejects.toThrow('scan boom');
    });
  });

  describe('discardEmailsByContact', () => {
    it('marks every email filed on the contact as discarded and keeps the rows', async () => {
      scanResolves(Model, [entry({ id: 'a' }), entry({ id: 'b' })]);
      Model.update.mockResolvedValue({});
      await expect(service.discardEmailsByContact('c-1')).resolves.toEqual({
        discarded: 2,
      });
      expect(Model.scan).toHaveBeenCalledWith({
        contact_id: { eq: 'c-1' },
        status: { eq: 'matched' },
      });
      expect(Model.update.mock.calls).toEqual([
        [{ id: 'a' }, { status: 'discarded' }],
        [{ id: 'b' }, { status: 'discarded' }],
      ]);
      expect(Model.delete).not.toHaveBeenCalled();
    });

    it('reports zero for a contact with no filed emails', async () => {
      scanResolves(Model, []);
      await expect(service.discardEmailsByContact('c-1')).resolves.toEqual({
        discarded: 0,
      });
      expect(Model.update).not.toHaveBeenCalled();
    });

    it('rejects when the emails cannot be read or updated', async () => {
      scanRejects(Model, new Error('scan boom'));
      await expect(service.discardEmailsByContact('c-1')).rejects.toThrow(
        'scan boom',
      );
      scanResolves(Model, [entry({ id: 'a' }), entry({ id: 'b' })]);
      Model.update.mockRejectedValue(new Error('update boom'));
      await expect(service.discardEmailsByContact('c-1')).rejects.toThrow(
        'update boom',
      );
      expect(Model.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('discardEmail', () => {
    it('marks the row discarded but keeps it (dedup hash stays resident)', async () => {
      Model.get.mockResolvedValue(entry({ status: 'unmatched' }));
      Model.update.mockResolvedValue(entry({ status: 'discarded' }));
      await service.discardEmail('hash-1');
      expect(Model.update).toHaveBeenCalledWith(
        { id: 'hash-1' },
        { status: 'discarded' },
      );
      expect(Model.delete).not.toHaveBeenCalled();
    });

    it('404s on a missing entry', async () => {
      Model.get.mockResolvedValue(undefined);
      await expect(service.discardEmail('nope')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('propagates update errors', async () => {
      Model.get.mockResolvedValue(entry());
      Model.update.mockRejectedValue(new Error('x'));
      await expect(service.discardEmail('hash-1')).rejects.toThrow('x');
    });
  });

  describe('getOriginalUrl', () => {
    it('presigns the entry object for 5 minutes', async () => {
      Model.get.mockResolvedValue(entry());
      signedUrl.mockResolvedValue('https://signed.example/abc');
      await expect(service.getOriginalUrl('hash-1')).resolves.toEqual({
        url: 'https://signed.example/abc',
      });
      const [, command, options] = signedUrl.mock.calls[0];
      expect(command.input).toEqual({
        Bucket: 'test-bucket',
        Key: 'inbound/abc123',
      });
      expect(options).toEqual({ expiresIn: 300 });
    });

    it('fails closed when EMAIL_BUCKET is unset (before any lookup)', async () => {
      delete process.env.EMAIL_BUCKET;
      await expect(service.getOriginalUrl('hash-1')).rejects.toThrow(
        InternalServerErrorException,
      );
      expect(Model.get).not.toHaveBeenCalled();
    });

    it('404s when the entry is missing', async () => {
      Model.get.mockResolvedValue(undefined);
      await expect(service.getOriginalUrl('nope')).rejects.toThrow(
        NotFoundException,
      );
      expect(signedUrl).not.toHaveBeenCalled();
    });

    it('404s when the entry has no stored original', async () => {
      Model.get.mockResolvedValue(entry({ s3_key: undefined }));
      await expect(service.getOriginalUrl('hash-1')).rejects.toThrow(
        'No original stored for this email',
      );
    });
  });
});
