import {
  BadRequestException, Body, ConflictException, Controller, Get, NotFoundException,
  Param, ParseUUIDPipe, Put, UseGuards,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { normaliseCustomDomain } from './custom-domain';
import { HostsService } from './hosts.service';

/**
 * Platform-admin: an agency's custom domain (gap R-4).
 *
 * This is the last step of runbook stage 2 that was still raw SQL. Bringing a
 * domain live is now: point DNS, set this. Caddy issues the certificate on the
 * first handshake and CORS reads the same allowlist.
 */
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('platform_admin')
@Controller('admin/agencies')
export class AdminDomainsController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly hosts: HostsService,
  ) {}

  private get platformDomain(): string {
    return (process.env.PLATFORM_DOMAIN ?? 'suave.test').trim().toLowerCase();
  }

  /**
   * The address every one of an agency's records points at. Read from the
   * environment so a move to another box is one variable, not a hunt through
   * the UI, the runbook and the Caddyfile.
   */
  private get platformIp(): string {
    return (process.env.PLATFORM_IP ?? '169.58.46.223').trim();
  }

  /** What the agency's domain is now, and the hosts it will answer on. */
  @Get(':vendorId/domain')
  async get(@Param('vendorId', ParseUUIDPipe) vendorId: string) {
    const [vendor] = await this.ds.query(`SELECT * FROM platform_agency($1)`, [vendorId]);
    if (!vendor) throw new NotFoundException('Property not found');
    return { ...vendor, hosts: hostsFor(vendor.customDomain), ip: this.platformIp };
  }

  /**
   * Set or clear it. An empty string clears — which is also how a domain is
   * released, and takes effect within the deny cache's ten seconds.
   */
  @Put(':vendorId/domain')
  async set(
    @Param('vendorId', ParseUUIDPipe) vendorId: string,
    @Body() body: { domain?: string | null },
  ) {
    const raw = (body?.domain ?? '').trim();

    if (!raw) {
      const [cleared] = await this.ds.query(`SELECT * FROM platform_set_custom_domain($1, NULL)`, [vendorId]);
      if (!cleared) throw new NotFoundException('Property not found');
      this.hosts.forget();
      return { ...cleared, hosts: [], ip: this.platformIp, cleared: true };
    }

    const parsed = normaliseCustomDomain(raw, this.platformDomain);
    if (!parsed.ok) throw new BadRequestException(parsed.error);

    try {
      const [updated] = await this.ds.query(
        `SELECT * FROM platform_set_custom_domain($1, $2)`, [vendorId, parsed.domain],
      );
      if (!updated) throw new NotFoundException('Property not found');
      // Without this, a domain just set stays refused for up to ten seconds and
      // the first browse fails — which is precisely when someone is watching.
      this.hosts.forget();
      return {
        ...updated,
        hosts: hostsFor(parsed.domain),
        ip: this.platformIp,
        normalised: parsed.changed,
      };
    } catch (e: any) {
      const msg = String(e?.message ?? '');
      if (msg.includes('DOMAIN_TAKEN')) {
        throw new ConflictException(`${parsed.domain} is already set on ${msg.split('DOMAIN_TAKEN:')[1] ?? 'another property'}.`);
      }
      if (msg.includes('VENDOR_NOT_FOUND')) throw new NotFoundException('Property not found');
      throw e;
    }
  }
}

/**
 * Every host an agency answers on once its domain is live, apex first because
 * that is the order a registrar's panel lists them in.
 *
 * These are exactly the labels `APP_LABELS` in `host-name.ts` will strip, plus
 * the apex — so anything listed here is a host the TLS allowlist will vouch
 * for. Leaving one out is not cosmetic: it is a record nobody creates, which
 * surfaces days later as one surface that will not load.
 */
export const hostsFor = (domain?: string | null): string[] =>
  !domain ? [] : [domain, ...['www', 'app', 'api', 'book'].map((l) => `${l}.${domain}`)];
