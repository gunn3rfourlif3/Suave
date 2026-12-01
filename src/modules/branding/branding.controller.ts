import { Controller, Get, Param } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { BrandingService } from './branding.service';

/**
 * Public, unauthenticated white-label theme lookup. Apps call this at boot
 * (before login) so the login screen is already branded.
 *   GET /branding/:slug  ->  complete Branding theme
 */
@Controller('branding')
export class BrandingController {
  constructor(private readonly branding: BrandingService) {}

  // Asked on every page render (the web server forwards the visitor's address),
  // so the default 120 a minute is too tight for a busy front desk.
  @Get(':slug') @Throttle({ default: { limit: 600, ttl: 60_000 } })
  get(@Param('slug') slug: string) {
    return this.branding.resolve(slug);
  }
}
