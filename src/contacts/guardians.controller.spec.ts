import { ForbiddenException } from '@nestjs/common';
import express from 'express';
import { GuardiansController } from './guardians.controller';
import { GuardiansService } from './guardians.service';

const reqAs = (groups?: string[]): express.Request =>
  ({ user: { groups } }) as unknown as express.Request;

describe('GuardiansController', () => {
  const service = {
    list: jest.fn(),
    add: jest.fn(),
    update: jest.fn(),
    setShare: jest.fn(),
    remove: jest.fn(),
  };
  const controller = new GuardiansController(
    service as unknown as GuardiansService,
  );
  const admin = reqAs(['Admins']);

  beforeEach(() => jest.resetAllMocks());

  it('passes an admin through to the service', async () => {
    service.list.mockResolvedValue([{ id: 'g' }]);
    service.add.mockResolvedValue({ id: 'g' });
    service.update.mockResolvedValue({ id: 'g' });
    service.remove.mockResolvedValue({ id: 'g' });

    await expect(controller.list(admin, 'm')).resolves.toEqual([{ id: 'g' }]);
    await controller.add(admin, 'm', { first_name: 'A' });
    await controller.update(admin, 'm', 'g', { relationship: 'Aunt' });
    const share = {
      from_month: '2027-01',
      kind: 'percent' as const,
      value: 50,
    };
    await controller.setShare(admin, 'm', 'g', share);
    await controller.remove(admin, 'm', 'g');

    expect(service.setShare).toHaveBeenCalledWith('m', 'g', share);

    expect(service.list).toHaveBeenCalledWith('m');
    expect(service.add).toHaveBeenCalledWith('m', { first_name: 'A' });
    expect(service.update).toHaveBeenCalledWith('m', 'g', {
      relationship: 'Aunt',
    });
    expect(service.remove).toHaveBeenCalledWith('m', 'g');
  });

  it.each([[['Tutors']], [['LeadTutors']], [['HeadTutors']], [undefined]])(
    'refuses everyone else (%s)',
    async (groups) => {
      const req = reqAs(groups);
      await expect(controller.list(req, 'm')).rejects.toThrow(
        ForbiddenException,
      );
      await expect(controller.add(req, 'm', {})).rejects.toThrow(
        ForbiddenException,
      );
      await expect(controller.update(req, 'm', 'g', {})).rejects.toThrow(
        ForbiddenException,
      );
      await expect(
        controller.setShare(req, 'm', 'g', {} as never),
      ).rejects.toThrow(ForbiddenException);
      await expect(controller.remove(req, 'm', 'g')).rejects.toThrow(
        ForbiddenException,
      );
      for (const fn of Object.values(service)) {
        expect(fn).not.toHaveBeenCalled();
      }
    },
  );
});
