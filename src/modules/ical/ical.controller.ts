import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { IcalService } from './ical.service';
import { AddFeedDto, IcalOverviewDto, UpdateFeedDto } from './ical.dto';

/**
 * A room's calendar for the channels to fetch. No session: Airbnb and
 * Booking.com cannot sign in, so the long random token in the address is the
 * key, and the calendar says "Reserved", never who.
 * `/public/ical/<token>/airbnb.ics` leaves out what came from Airbnb (so it
 * is not sent back where it came from); `booking_com.ics` likewise;
 * `all.ics` for any other calendar.
 */
@Controller('public/ical')
export class PublicIcalController {
  constructor(private readonly ical: IcalService) {}

  // Generous: an OTA fetches every listing it syncs from the same few
  // addresses, across every Suave property, so a tight per-IP limit would
  // cut a channel off rather than slow an abuser holding no token.
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @Get(':token/:file')
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('X-Robots-Tag', 'noindex')
  calendar(@Param('token') token: string, @Param('file') file: string) {
    return this.ical.exportCalendar(token, file);
  }
}

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * Channel calendars of a property. The desk sees the feeds, their health and
 * conflicts and may sync now; owners and managers link and change them and
 * are the only ones shown the export addresses.
 */
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('ical')
export class IcalController {
  constructor(private readonly ical: IcalService) {}

  @Get() @Roles('vendor_owner', 'manager', 'front_desk')
  overview(@Query() q: IcalOverviewDto) {
    return this.ical.overview(q.propertyId);
  }

  @Post('feeds') @Roles('vendor_owner', 'manager')
  add(@Body() dto: AddFeedDto) {
    return this.ical.addFeed(dto);
  }

  @Patch('feeds/:id') @Roles('vendor_owner', 'manager')
  update(@Param('id', uuid) id: string, @Body() dto: UpdateFeedDto) {
    return this.ical.updateFeed(id, dto);
  }

  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  @Post('feeds/:id/sync') @HttpCode(200) @Roles('vendor_owner', 'manager', 'front_desk')
  sync(@Param('id', uuid) id: string) {
    return this.ical.syncNow(id);
  }

  @Post('events/:id/dismiss') @HttpCode(200) @Roles('vendor_owner', 'manager', 'front_desk')
  dismiss(@Param('id', uuid) id: string) {
    return this.ical.dismiss(id);
  }

  /** A leaked export address is closed by giving the room a new one; the channels must be given it again. */
  @Post('rooms/:id/rotate') @HttpCode(200) @Roles('vendor_owner', 'manager')
  rotate(@Param('id', uuid) id: string) {
    return this.ical.rotateToken(id);
  }
}
