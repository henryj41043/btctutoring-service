import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Logger,
  Param,
  Post,
  Put,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ContactsService } from './contacts.service';
import { AuthGuard } from '@nestjs/passport';
import express from 'express';
import { User } from '../models/user.model';
import { CONTACT_ADDRESS_FIELDS, Contact } from '../models/contact.model';
import { isTutorLike } from '../models/user-groups';

@Controller('contacts')
export class ContactsController {
  constructor(private readonly contactsService: ContactsService) {}

  @Get()
  @UseGuards(AuthGuard('jwt'))
  async getContacts(
    @Request() req: express.Request,
    @Query('id') id: string,
    @Query('staff') staff: string,
    @Query('view') view: string,
  ): Promise<any> {
    const user: User = req.user as User;
    const isAdmin: boolean = (user.groups ?? []).includes('Admins');
    if (isAdmin) {
      if (id) {
        return this.contactsService.getContact(id);
      } else if (staff === 'true') {
        return this.contactsService.getStaffContacts();
      } else if (view === 'summary') {
        return this.contactsService.getContactsSummary();
      } else {
        return this.contactsService.getContacts();
      }
    } else if (id && id === user.contact) {
      // Any authenticated user may fetch their own contact record.
      // This is required by the login flow to load the user's profile.
      // Mailing addresses are admin-only data, even on one's own record.
      const own = (await this.contactsService.getContact(
        id,
      )) as unknown as Record<string, unknown>[];
      return own.map((record) => ContactsController.withoutAddress(record));
    } else if (staff === 'true' && isTutorLike(user.groups ?? [])) {
      // Tutors get a names-only staff list (for resolving tutor display
      // names) — never full records, which carry pay rates.
      const contacts = (await this.contactsService.getStaffContacts()) as {
        id?: string;
        first_name?: string;
        last_name?: string;
      }[];
      return contacts.map(({ id: cid, first_name, last_name }) => ({
        id: cid,
        first_name,
        last_name,
      }));
    } else {
      Logger.error('User not authorized to get contacts');
      throw new ForbiddenException('Unauthorized');
    }
  }

  /** A plain copy of a contact record with the mailing address removed. */
  private static withoutAddress(
    record: Record<string, unknown>,
  ): Record<string, unknown> {
    const source = record as { toJSON?: () => Record<string, unknown> };
    const plain: Record<string, unknown> =
      typeof source.toJSON === 'function' ? source.toJSON() : { ...record };
    for (const field of CONTACT_ADDRESS_FIELDS) {
      delete plain[field];
    }
    return plain;
  }

  @Post()
  @UseGuards(AuthGuard('jwt'))
  async createContact(
    @Request() req: express.Request,
    @Body() contact: Contact,
  ) {
    const user: User = req.user as User;
    const isAdmin: boolean = (user.groups ?? []).includes('Admins');
    if (isAdmin) {
      return this.contactsService.createContact(contact);
    } else {
      Logger.error('User not authorized to create contacts');
      throw new ForbiddenException('Unauthorized');
    }
  }

  @Put()
  @UseGuards(AuthGuard('jwt'))
  async updateContact(
    @Request() req: express.Request,
    @Body() contact: Contact,
  ) {
    const user: User = req.user as User;
    const isAdmin: boolean = (user.groups ?? []).includes('Admins');
    if (isAdmin) {
      return this.contactsService.updateContact(contact);
    } else {
      Logger.error('User not authorized to update contacts');
      throw new ForbiddenException('Unauthorized');
    }
  }

  /**
   * A tutor saves their own tutoring availability (client 2026-11-26). The
   * record is always the caller's own (the contact id comes from the token,
   * never from the request) and only its availability is written. Admins
   * keep using the full update above; Support Staff do not tutor.
   */
  @Put('availability')
  @UseGuards(AuthGuard('jwt'))
  async updateOwnAvailability(
    @Request() req: express.Request,
    @Body() body: { availability?: unknown },
  ) {
    const user: User = req.user as User;
    if (!user.contact || !isTutorLike(user.groups ?? [])) {
      Logger.error('User not authorized to update availability');
      throw new ForbiddenException('Unauthorized');
    }
    return this.contactsService.updateOwnAvailability(
      user.contact,
      body?.availability,
    );
  }

  @Delete(':id')
  @UseGuards(AuthGuard('jwt'))
  async deleteContact(
    @Request() req: express.Request,
    @Param('id') id: string,
  ): Promise<any> {
    const user: User = req.user as User;
    const isAdmin: boolean = (user.groups ?? []).includes('Admins');
    if (isAdmin) {
      return this.contactsService.deleteContact(id);
    } else {
      Logger.error('User not authorized to delete contacts');
      throw new ForbiddenException('Unauthorized');
    }
  }
}
