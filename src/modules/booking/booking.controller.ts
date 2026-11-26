import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { BookingService } from './booking.service';
import { BookDto, SearchDto, SiteQueryDto, SiteSettingsDto } from './booking.dto';

/**
 * The public booking site. No session: the guest is not a user, and the site
 * is found from the host the web app was asked for. Searching is throttled
 * like the payment page; booking harder still, because each booking holds a
 * room for half an hour.
 */
@Controller('public/booking')
export class PublicBookingController {
  constructor(private readonly booking: BookingService) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('site')
  site(@Query() q: SiteQueryDto) {
    return this.booking.site(q);
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('availability')
  availability(@Query() q: SearchDto) {
    return this.booking.availability(q);
  }

  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('reservations') @HttpCode(201)
  book(@Body() dto: BookDto) {
    return this.booking.book(dto);
  }
}

const uuid = new ParseUUIDPipe({ version: '4' });

/** The site's settings live with the property; owners and managers change them. */
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('properties/:id/booking-site')
export class BookingSiteController {
  constructor(private readonly booking: BookingService) {}

  @Get() @Roles('vendor_owner', 'manager', 'front_desk')
  get(@Param('id', uuid) id: string) {
    return this.booking.settings(id);
  }

  @Put() @Roles('vendor_owner', 'manager')
  save(@Param('id', uuid) id: string, @Body() dto: SiteSettingsDto) {
    return this.booking.saveSettings(id, dto);
  }
}
