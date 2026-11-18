import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { IsUUID } from 'class-validator';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { TodayService } from './today.service';

class TodayQuery {
  @IsUUID() propertyId: string;
}

/** Housekeeping gets its own board on Day 12; Today carries guest names and bookings, so it is the desk's. */
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('today')
export class TodayController {
  constructor(private readonly today: TodayService) {}

  @Get() @Roles('vendor_owner', 'manager', 'front_desk')
  get(@Query() q: TodayQuery) {
    return this.today.forProperty(q.propertyId);
  }
}
