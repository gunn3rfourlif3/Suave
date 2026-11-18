import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { GuestsService } from './guests.service';
import {
  CreateGuestDto, IdentityDto, ListGuestsDto, MarketingDto, OccasionDto, SpecialDto, UpdateGuestDto, WithdrawDto,
} from './guests.dto';

/**
 * The front desk looks after guests, so it reads and writes profiles,
 * including allergies (the kitchen needs them) and the identity document it
 * captures at check-in. Reading a full ID or passport number back is for
 * owners and managers; everyone else sees the last four. Housekeeping and
 * maintenance never see guest profiles.
 */
const DESK = ['vendor_owner', 'manager', 'front_desk'] as const;
const uuid = new ParseUUIDPipe({ version: '4' });

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('guests')
export class GuestsController {
  constructor(private readonly guests: GuestsService) {}

  @Get() @Roles(...DESK)
  list(@Query() q: ListGuestsDto) {
    return this.guests.list(q);
  }

  @Post() @Roles(...DESK)
  create(@Body() body: CreateGuestDto) {
    return this.guests.create(body);
  }

  @Get(':id') @Roles(...DESK)
  get(@Param('id', uuid) id: string) {
    return this.guests.get(id);
  }

  @Patch(':id') @Roles(...DESK)
  update(@Param('id', uuid) id: string, @Body() body: UpdateGuestDto) {
    return this.guests.update(id, body);
  }

  @Put(':id/identity') @Roles(...DESK)
  setIdentity(@Param('id', uuid) id: string, @Body() body: IdentityDto) {
    return this.guests.setIdentity(id, body);
  }

  @Get(':id/identity') @Roles('vendor_owner', 'manager')
  revealIdentity(@Param('id', uuid) id: string) {
    return this.guests.revealIdentity(id);
  }

  @Delete(':id/identity') @Roles(...DESK)
  clearIdentity(@Param('id', uuid) id: string) {
    return this.guests.clearIdentity(id);
  }

  @Put(':id/special') @Roles(...DESK)
  setSpecial(@Param('id', uuid) id: string, @Body() body: SpecialDto) {
    return this.guests.setSpecial(id, body);
  }

  @Post(':id/special/withdraw') @Roles(...DESK)
  withdrawSpecial(@Param('id', uuid) id: string, @Body() body: WithdrawDto) {
    return this.guests.withdrawSpecial(id, body);
  }

  @Put(':id/marketing') @Roles(...DESK)
  marketing(@Param('id', uuid) id: string, @Body() body: MarketingDto) {
    return this.guests.setMarketing(id, body);
  }

  @Post(':id/occasions') @Roles(...DESK)
  addOccasion(@Param('id', uuid) id: string, @Body() body: OccasionDto) {
    return this.guests.addOccasion(id, body);
  }

  @Delete(':id/occasions/:occasionId') @Roles(...DESK)
  removeOccasion(@Param('id', uuid) id: string, @Param('occasionId', uuid) occasionId: string) {
    return this.guests.removeOccasion(id, occasionId);
  }
}
