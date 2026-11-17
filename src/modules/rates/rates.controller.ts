import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { RatesService } from './rates.service';
import {
  CreatePolicyDto, CreateRatePlanDto, CreateSeasonDto, PutPriceDto, QuoteDto, UpdatePolicyDto, UpdateRatePlanDto,
  UpdateSeasonDto,
} from './rates.dto';

/**
 * Prices are commercial: only the owner and managers change them. The front
 * desk reads them and quotes; housekeeping and maintenance have no use for
 * them, so they are not shown what rooms sell for.
 */
const READ = ['vendor_owner', 'manager', 'front_desk'] as const;
const WRITE = ['vendor_owner', 'manager'] as const;
const uuid = new ParseUUIDPipe({ version: '4' });

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class RatesController {
  constructor(private readonly rates: RatesService) {}

  @Get('rates') @Roles(...READ)
  forProperty(@Query('propertyId', uuid) propertyId: string) {
    return this.rates.forProperty(propertyId);
  }

  @Post('quotes') @Roles(...READ)
  quote(@Body() body: QuoteDto) {
    return this.rates.quote(body);
  }

  @Post('cancellation-policies') @Roles(...WRITE)
  createPolicy(@Body() body: CreatePolicyDto) {
    return this.rates.createPolicy(body);
  }

  @Patch('cancellation-policies/:id') @Roles(...WRITE)
  updatePolicy(@Param('id', uuid) id: string, @Body() body: UpdatePolicyDto) {
    return this.rates.updatePolicy(id, body);
  }

  @Delete('cancellation-policies/:id') @Roles(...WRITE)
  removePolicy(@Param('id', uuid) id: string) {
    return this.rates.removePolicy(id);
  }

  @Post('rate-plans') @Roles(...WRITE)
  createRatePlan(@Body() body: CreateRatePlanDto) {
    return this.rates.createRatePlan(body);
  }

  @Patch('rate-plans/:id') @Roles(...WRITE)
  updateRatePlan(@Param('id', uuid) id: string, @Body() body: UpdateRatePlanDto) {
    return this.rates.updateRatePlan(id, body);
  }

  @Delete('rate-plans/:id') @Roles(...WRITE)
  removeRatePlan(@Param('id', uuid) id: string) {
    return this.rates.removeRatePlan(id);
  }

  @Post('seasons') @Roles(...WRITE)
  createSeason(@Body() body: CreateSeasonDto) {
    return this.rates.createSeason(body);
  }

  @Patch('seasons/:id') @Roles(...WRITE)
  updateSeason(@Param('id', uuid) id: string, @Body() body: UpdateSeasonDto) {
    return this.rates.updateSeason(id, body);
  }

  @Delete('seasons/:id') @Roles(...WRITE)
  removeSeason(@Param('id', uuid) id: string) {
    return this.rates.removeSeason(id);
  }

  @Put('rate-prices') @Roles(...WRITE)
  putPrice(@Body() body: PutPriceDto) {
    return this.rates.putPrice(body);
  }

  @Delete('rate-prices/:id') @Roles(...WRITE)
  removePrice(@Param('id', uuid) id: string) {
    return this.rates.removePrice(id);
  }
}
