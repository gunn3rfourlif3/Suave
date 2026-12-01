import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { ReportsService } from './reports.service';
import { PaceDto, ReportRangeDto } from './reports.dto';

/** Revenue is the owner's business: owners and managers only. */
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('performance') @Roles('vendor_owner', 'manager')
  performance(@Query() q: ReportRangeDto) {
    return this.reports.performance(q);
  }

  @Get('pace') @Roles('vendor_owner', 'manager')
  pace(@Query() q: PaceDto) {
    return this.reports.pace(q);
  }
}
