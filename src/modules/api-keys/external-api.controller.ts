import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiKeyGuard } from './api-key.guard';
import { TenantContextService } from '@common/tenancy/tenant-context.service';

/**
 * Machine-to-machine API, authenticated by API key and RLS-scoped to the key's
 * vendor by the guard plus the global interceptor. Only a key check for now;
 * availability and reservation reads land with those modules.
 */
@UseGuards(ApiKeyGuard)
@Controller('v1')
export class ExternalApiController {
  constructor(private readonly tenant: TenantContextService) {}

  @Get('whoami')
  whoami() {
    return { vendorId: this.tenant.vendorId };
  }
}
