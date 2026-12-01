import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { RetentionService } from './retention.service';
import { EraseGuestDto } from './retention.dto';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * Erasure cannot be undone, so it is the owner's or manager's decision, not
 * the desk's, and it is slow on purpose: a handful a minute is plenty for
 * requests that arrive one guest at a time.
 */
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class RetentionController {
  constructor(private readonly retention: RetentionService) {}

  @Get('retention/policy') @Roles('vendor_owner', 'manager', 'front_desk')
  policy() {
    return this.retention.policy;
  }

  @Post('guests/:id/erase') @HttpCode(200) @Roles('vendor_owner', 'manager')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  erase(@Param('id', uuid) id: string, @Body() body: EraseGuestDto) {
    return this.retention.erase(id, body.reason);
  }
}
