import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { ReservationsService } from './reservations.service';
import {
  AvailabilityDto, ChangeStayDto, CreateReservationDto, ListReservationsDto, StatusDto, UpdateReservationDto,
} from './reservations.dto';

/**
 * The front desk books, moves and checks guests in and out. Housekeeping and
 * maintenance get their own views of arrivals and departures on Day 12; the
 * booking itself (guest contact, price) is not theirs to read.
 */
const DESK = ['vendor_owner', 'manager', 'front_desk'] as const;
const uuid = new ParseUUIDPipe({ version: '4' });

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class ReservationsController {
  constructor(private readonly reservations: ReservationsService) {}

  @Get('reservations') @Roles(...DESK)
  list(@Query() q: ListReservationsDto) {
    return this.reservations.list(q);
  }

  @Get('availability') @Roles(...DESK)
  availability(@Query() q: AvailabilityDto) {
    return this.reservations.availability(q);
  }

  @Get('reservations/:id') @Roles(...DESK)
  get(@Param('id', uuid) id: string) {
    return this.reservations.get(id);
  }

  @Post('reservations') @Roles(...DESK)
  create(@Body() body: CreateReservationDto) {
    return this.reservations.create(body);
  }

  @Patch('reservations/:id') @Roles(...DESK)
  update(@Param('id', uuid) id: string, @Body() body: UpdateReservationDto) {
    return this.reservations.update(id, body);
  }

  @Post('reservations/:id/change') @Roles(...DESK)
  change(@Param('id', uuid) id: string, @Body() body: ChangeStayDto) {
    return this.reservations.change(id, body);
  }

  @Post('reservations/:id/status') @Roles(...DESK)
  status(@Param('id', uuid) id: string, @Body() body: StatusDto) {
    return this.reservations.setStatus(id, body);
  }
}
