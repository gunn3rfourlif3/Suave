import { Controller, Get, UseGuards } from '@nestjs/common';
import { MeService } from './me.service';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { CurrentTenant } from '@modules/auth/current-tenant.decorator';

/** Self-service API for any authenticated staff member. */
@UseGuards(JwtAuthGuard)
@Controller('me')
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get('profile')
  profile(@CurrentTenant() principal: { userId: string }) {
    return this.me.profile(principal.userId);
  }
}
