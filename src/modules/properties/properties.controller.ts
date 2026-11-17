import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { PropertiesService } from './properties.service';
import {
  CreatePropertyDto, CreateRoomDto, CreateRoomTypeDto, UpdatePropertyDto, UpdateRoomDto, UpdateRoomTypeDto,
} from './properties.dto';

/**
 * Every staff role can read the inventory (housekeeping needs the room list,
 * the front desk the room types); only the owner and managers change it,
 * because a renamed or retyped room changes what guests are sold.
 */
const READ = ['vendor_owner', 'manager', 'front_desk', 'housekeeping', 'maintenance'] as const;
const WRITE = ['vendor_owner', 'manager'] as const;

const uuid = new ParseUUIDPipe({ version: '4' });
const optionalUuid = new ParseUUIDPipe({ version: '4', optional: true });

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class PropertiesController {
  constructor(private readonly service: PropertiesService) {}

  @Get('properties') @Roles(...READ)
  listProperties() {
    return this.service.listProperties();
  }

  @Get('properties/:id') @Roles(...READ)
  getProperty(@Param('id', uuid) id: string) {
    return this.service.getProperty(id);
  }

  @Post('properties') @Roles(...WRITE)
  createProperty(@Body() body: CreatePropertyDto) {
    return this.service.createProperty(body);
  }

  @Patch('properties/:id') @Roles(...WRITE)
  updateProperty(@Param('id', uuid) id: string, @Body() body: UpdatePropertyDto) {
    return this.service.updateProperty(id, body);
  }

  @Delete('properties/:id') @Roles(...WRITE)
  removeProperty(@Param('id', uuid) id: string) {
    return this.service.removeProperty(id);
  }

  @Get('room-types') @Roles(...READ)
  listRoomTypes(@Query('propertyId', optionalUuid) propertyId?: string) {
    return this.service.listRoomTypes(propertyId);
  }

  @Post('room-types') @Roles(...WRITE)
  createRoomType(@Body() body: CreateRoomTypeDto) {
    return this.service.createRoomType(body);
  }

  @Patch('room-types/:id') @Roles(...WRITE)
  updateRoomType(@Param('id', uuid) id: string, @Body() body: UpdateRoomTypeDto) {
    return this.service.updateRoomType(id, body);
  }

  @Delete('room-types/:id') @Roles(...WRITE)
  removeRoomType(@Param('id', uuid) id: string) {
    return this.service.removeRoomType(id);
  }

  @Get('rooms') @Roles(...READ)
  listRooms(@Query('propertyId', optionalUuid) propertyId?: string) {
    return this.service.listRooms(propertyId);
  }

  @Post('rooms') @Roles(...WRITE)
  createRoom(@Body() body: CreateRoomDto) {
    return this.service.createRoom(body);
  }

  @Patch('rooms/:id') @Roles(...WRITE)
  updateRoom(@Param('id', uuid) id: string, @Body() body: UpdateRoomDto) {
    return this.service.updateRoom(id, body);
  }

  @Delete('rooms/:id') @Roles(...WRITE)
  removeRoom(@Param('id', uuid) id: string) {
    return this.service.removeRoom(id);
  }
}
