import { INestApplication } from '@nestjs/common';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import request from 'supertest';
import { ContactsController } from '../../src/contacts/contacts.controller';
import { ContactsService } from '../../src/contacts/contacts.service';
import { GuardiansController } from '../../src/contacts/guardians.controller';
import { GuardiansService } from '../../src/contacts/guardians.service';
import { ContactsModel } from '../../src/models/contacts.model';
import { StudentsModel } from '../../src/models/students.model';
import { BillingModel } from '../../src/models/billing.model';
import { ModelMock, scanResolves } from '../model-mock';
import { bootIntegrationApp } from './helpers';

jest.mock('../../src/models/contacts.model', () => ({
  ContactsModel: require('../model-mock').makeModelMock(),
}));

jest.mock('../../src/models/students.model', () => ({
  StudentsModel: require('../model-mock').makeModelMock(),
}));

jest.mock('../../src/models/billing.model', () => ({
  BillingModel: require('../model-mock').makeModelMock(),
}));

const Model = ContactsModel as unknown as ModelMock;

describe('Contacts (integration)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await bootIntegrationApp({
      controllers: [ContactsController, GuardiansController],
      providers: [
        ContactsService,
        GuardiansService,
        {
          provide: DynamoDBDocumentClient,
          useValue: { send: jest.fn().mockResolvedValue({ Items: [] }) },
        },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  const server = () => app.getHttpServer();

  it('admin lists all contacts (controller -> service -> model)', async () => {
    scanResolves(Model, [{ id: 'c-1', first_name: 'Ada' }]);

    const res = await request(server())
      .get('/contacts')
      .set('x-test-role', 'admin');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: 'c-1', first_name: 'Ada' }]);
    expect(Model.scan).toHaveBeenCalledWith();
  });

  it('admin fetches a single contact by id', async () => {
    Model.get.mockResolvedValue({ id: 'c-1' });
    const res = await request(server())
      .get('/contacts?id=c-1')
      .set('x-test-role', 'admin');
    expect(res.status).toBe(200);
    expect(Model.get).toHaveBeenCalledWith('c-1');
  });

  it('tutor may fetch their own contact', async () => {
    Model.get.mockResolvedValue({ id: 'contact-tutor' });
    const res = await request(server())
      .get('/contacts?id=contact-tutor')
      .set('x-test-role', 'tutor');
    expect(res.status).toBe(200);
  });

  it('tutor requesting another contact is rejected by the controller', async () => {
    const res = await request(server())
      .get('/contacts?id=someone-else')
      .set('x-test-role', 'tutor');
    // The controller throws ForbiddenException -> 403.
    expect(res.status).toBe(403);
    expect(Model.get).not.toHaveBeenCalled();
  });

  it('admin creates a contact', async () => {
    Model.__save.mockResolvedValue(undefined);
    const res = await request(server())
      .post('/contacts')
      .set('x-test-role', 'admin')
      .send({
        first_name: 'Grace',
        last_name: 'Hopper',
        email: 'grace@example.com',
        phone_number: '5550000000',
        service: 'Tutoring',
      });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Contact created successfully.');
  });

  it('a weekly family needs its weekday (service validation, 400)', async () => {
    const res = await request(server())
      .post('/contacts')
      .set('x-test-role', 'admin')
      .send({ first_name: 'Wen', last_name: 'Kly', billing_cycle: 'weekly' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(
      'A weekly billing cycle needs the weekday the family is billed on.',
    );
  });

  it('non-admin cannot create a contact', async () => {
    const res = await request(server())
      .post('/contacts')
      .set('x-test-role', 'tutor')
      .send({
        first_name: 'X',
        last_name: 'Y',
        email: 'x@example.com',
        phone_number: '5551112222',
        service: 'Tutoring',
      });
    expect(res.status).toBe(403);
    expect(Model.__save).not.toHaveBeenCalled();
  });

  it('rejects a contact with an invalid availability block (ValidationPipe)', async () => {
    const res = await request(server())
      .post('/contacts')
      .set('x-test-role', 'admin')
      .send({
        first_name: 'Bad',
        last_name: 'Data',
        email: 'bad@example.com',
        phone_number: '5559998888',
        service: 'Tutoring',
        availability: [{ days: 'not-an-array', start_time: 1, end_time: 2 }],
      });
    expect(res.status).toBe(400);
  });

  describe('/contacts/:id/guardians (families with several parents)', () => {
    const rows: Record<string, object> = {
      main: { id: 'main', first_name: 'Ada', service: 'Tutoring' },
      other: { id: 'other', first_name: 'Will', service: 'Tutoring' },
      linked: { id: 'linked', service: 'Tutoring', family_id: 'main' },
    };
    beforeEach(() => {
      Model.get.mockReset();
      Model.update.mockReset();
      Model.get.mockImplementation((id: string) => Promise.resolve(rows[id]));
      Model.update.mockResolvedValue({});
      scanResolves(Model, []);
      scanResolves(StudentsModel as unknown as ModelMock, []);
      scanResolves(BillingModel as unknown as ModelMock, []);
    });

    it('an admin sets a parent’s share of the bill', async () => {
      const share = { from_month: '2999-01', kind: 'percent', value: 50 };
      const send = (body: object, role = 'admin') =>
        request(server())
          .put('/contacts/main/guardians/linked/share')
          .set('x-test-role', role)
          .send(body);
      const res = await send(share);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: 'linked', billing_shares: [share] });
      expect((await send({ ...share, value: 101 })).status).toBe(400);
      expect((await send(share, 'tutor')).status).toBe(403);
      expect(Model.update).toHaveBeenCalledTimes(1);
    });

    it('an admin links an existing contact', async () => {
      const res = await request(server())
        .post('/contacts/main/guardians')
        .set('x-test-role', 'admin')
        .send({ contact_id: 'other', relationship: 'Father' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: 'other' });
      expect(Model.update).toHaveBeenCalledWith(
        { id: 'other' },
        { family_id: 'main', relationship: 'Father', service: 'Tutoring' },
      );
    });

    it('an admin lists, edits and unlinks', async () => {
      scanResolves(Model, [rows.linked]);
      const list = await request(server())
        .get('/contacts/main/guardians')
        .set('x-test-role', 'admin');
      expect(list.status).toBe(200);
      expect((list.body as { id: string }[]).map((g) => g.id)).toEqual([
        'linked',
      ]);
      const edit = await request(server())
        .put('/contacts/main/guardians/linked')
        .set('x-test-role', 'admin')
        .send({ relationship: 'Aunt', family_emails: true });
      expect(edit.status).toBe(200);
      expect(Model.update).toHaveBeenLastCalledWith(
        { id: 'linked' },
        { $SET: { relationship: 'Aunt', family_emails: true } },
      );
      const unlink = await request(server())
        .delete('/contacts/main/guardians/linked')
        .set('x-test-role', 'admin');
      expect(unlink.status).toBe(200);
      expect(Model.update).toHaveBeenLastCalledWith(
        { id: 'linked' },
        {
          $REMOVE: [
            'family_id',
            'relationship',
            'billing_shares',
            'family_emails',
          ],
        },
      );
    });

    it('refuses a person who is already in the family (409)', async () => {
      const res = await request(server())
        .post('/contacts/main/guardians')
        .set('x-test-role', 'admin')
        .send({ contact_id: 'linked' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('This person is already in the family.');
    });

    it('refuses to delete the main parent while others are linked (409)', async () => {
      scanResolves(Model, [rows.linked]);
      const res = await request(server())
        .delete('/contacts/main')
        .set('x-test-role', 'admin');
      expect(res.status).toBe(409);
    });

    it('refuses a tutor', async () => {
      const res = await request(server())
        .get('/contacts/main/guardians')
        .set('x-test-role', 'tutor');
      expect(res.status).toBe(403);
    });
  });

  describe("PUT /contacts/availability (a tutor's own availability)", () => {
    const availability = [
      { days: ['MONDAY', 'THURSDAY'], start_time: '16:00', end_time: '21:30' },
    ];

    beforeEach(() => {
      Model.get.mockReset();
      Model.update.mockReset();
    });

    it('a tutor saves their own availability: only that field, only their record', async () => {
      Model.get.mockResolvedValue({ id: 'contact-tutor', hourly_rate: 40 });
      Model.update.mockResolvedValue({ id: 'contact-tutor', hourly_rate: 40 });

      const res = await request(server())
        .put('/contacts/availability')
        .set('x-test-role', 'tutor')
        .send({ availability, id: 'someone-else', hourly_rate: 500 });

      expect(res.status).toBe(200);
      // Never the record: it carries admin-only data.
      expect(res.body).toEqual({ id: 'contact-tutor', availability });
      expect(Model.update).toHaveBeenCalledTimes(1);
      expect(Model.update).toHaveBeenCalledWith(
        { id: 'contact-tutor' },
        { availability },
      );
    });

    it.each(['lead', 'head'])('a %s tutor may save too', async (role) => {
      Model.get.mockResolvedValue({ id: `contact-${role}` });
      Model.update.mockResolvedValue({});
      const res = await request(server())
        .put('/contacts/availability')
        .set('x-test-role', role)
        .send({ availability });
      expect(res.status).toBe(200);
      expect(Model.update).toHaveBeenCalledWith(
        { id: `contact-${role}` },
        { availability },
      );
    });

    it('an invalid block is a 400 with a readable message, nothing written', async () => {
      const res = await request(server())
        .put('/contacts/availability')
        .set('x-test-role', 'tutor')
        .send({
          availability: [
            { days: ['MONDAY'], start_time: '20:00', end_time: '16:00' },
          ],
        });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(
        'Availability 1 must start before it ends.',
      );
      expect(Model.update).not.toHaveBeenCalled();
    });

    it('a body without availability is a 400', async () => {
      const res = await request(server())
        .put('/contacts/availability')
        .set('x-test-role', 'tutor')
        .send({});
      expect(res.status).toBe(400);
      expect(Model.update).not.toHaveBeenCalled();
    });

    it.each(['support', 'none', 'admin'])(
      '%s is refused (403)',
      async (role) => {
        const res = await request(server())
          .put('/contacts/availability')
          .set('x-test-role', role)
          .send({ availability });
        expect(res.status).toBe(403);
        expect(Model.update).not.toHaveBeenCalled();
      },
    );

    it('a tutor still cannot use the full contact update', async () => {
      const res = await request(server())
        .put('/contacts')
        .set('x-test-role', 'tutor')
        .send({ id: 'contact-tutor', hourly_rate: 500 });
      expect(res.status).toBe(403);
      expect(Model.update).not.toHaveBeenCalled();
    });
  });

  it('admin deletes a contact', async () => {
    Model.get.mockResolvedValue({ id: 'c-1' });
    Model.delete.mockResolvedValue(undefined);
    const res = await request(server())
      .delete('/contacts/c-1')
      .set('x-test-role', 'admin');
    expect(res.status).toBe(200);
    expect(Model.delete).toHaveBeenCalledWith({ id: 'c-1' });
  });
});
