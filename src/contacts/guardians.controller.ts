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
  Request,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import express from 'express';
import { User } from '../models/user.model';
import {
  AddGuardianRequest,
  BillingShare,
  GuardianView,
  UpdateGuardianRequest,
} from '../models/guardian.model';
import { GuardiansService } from './guardians.service';

/** The extra parents and guardians of a family. Admins only. */
@Controller('contacts/:id/guardians')
export class GuardiansController {
  constructor(private readonly guardians: GuardiansService) {}

  private assertAdmin(req: express.Request): void {
    if (!((req.user as User).groups ?? []).includes('Admins')) {
      Logger.error('User not authorized to manage family links');
      throw new ForbiddenException('Unauthorized');
    }
  }

  @Get()
  @UseGuards(AuthGuard('jwt'))
  async list(
    @Request() req: express.Request,
    @Param('id') id: string,
  ): Promise<GuardianView[]> {
    this.assertAdmin(req);
    return this.guardians.list(id);
  }

  @Post()
  @UseGuards(AuthGuard('jwt'))
  async add(
    @Request() req: express.Request,
    @Param('id') id: string,
    @Body() body: AddGuardianRequest,
  ): Promise<{ id: string }> {
    this.assertAdmin(req);
    return this.guardians.add(id, body);
  }

  @Put(':guardianId')
  @UseGuards(AuthGuard('jwt'))
  async update(
    @Request() req: express.Request,
    @Param('id') id: string,
    @Param('guardianId') guardianId: string,
    @Body() body: UpdateGuardianRequest,
  ): Promise<{ id: string }> {
    this.assertAdmin(req);
    return this.guardians.update(id, guardianId, body);
  }

  /** What this parent pays of the family's bill from a month on (0 = nothing). */
  @Put(':guardianId/share')
  @UseGuards(AuthGuard('jwt'))
  async setShare(
    @Request() req: express.Request,
    @Param('id') id: string,
    @Param('guardianId') guardianId: string,
    @Body() share: BillingShare,
  ): Promise<{ id: string; billing_shares: BillingShare[] }> {
    this.assertAdmin(req);
    return this.guardians.setShare(id, guardianId, share);
  }

  @Delete(':guardianId')
  @UseGuards(AuthGuard('jwt'))
  async remove(
    @Request() req: express.Request,
    @Param('id') id: string,
    @Param('guardianId') guardianId: string,
  ): Promise<{ id: string }> {
    this.assertAdmin(req);
    return this.guardians.remove(id, guardianId);
  }
}
